/**
 * Receber compra: UMA tela para lançar a mercadoria que chegou (produto novo ou já cadastrado, de vários fornecedores, com a
 * grade de cores e tamanhos). Substitui, para quem testa, os caminhos de "Novo produto", "Nova entrada" e "Produto já cadastrado".
 *
 *   home    fornecedor, busca "qual peça chegou?", lista da compra
 *   review  total por fornecedor (desconto de cada um), frete, etiquetas
 *   done    compra lançada, etiquetas na fila
 *
 * O rascunho fica no aparelho. Nada vai ao servidor até "Lançar no estoque": um só envio, tudo ou nada (utils/receivePurchase).
 * Atrás da chave `receberCompra` (constants/features.ts): só existe no ambiente de teste.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput as RNTextInput, TouchableOpacity, View } from 'react-native';
import { TextInput } from 'react-native-paper';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';

import FeatureGate from '@/components/FeatureGate';
import PageHeader from '@/components/layout/PageHeader';
import AppButton from '@/components/ui/AppButton';
import PieceSheet, { type PieceModel } from '@/components/receber/PieceSheet';
import SupplierSheet from '@/components/receber/SupplierSheet';
import BottomSheet from '@/components/ui/BottomSheet';
import ProgressOverlay from '@/components/ui/ProgressOverlay';
import { createCategory } from '@/services/categoryService';
import { addStoreSize, getStoreSizes } from '@/services/sizeService';
import { getPurchaseChoices, getStockEntryById } from '@/services/stockEntryService';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { getFinanceOverview } from '@/services/financeService';
import { uploadProductImageWithFallback } from '@/services/uploadService';
import { SCAN_PHASE_TEXT, scanPercent, type ScanPhase } from '@/utils/scanProgress';
import { shrinkImageForScan } from '@/utils/shrinkImage';
import { scanProductImage } from '@/services/aiService';
import { requestCameraPermissionFriendly, requestGalleryPermissionFriendly } from '@/utils/permissions';
import { confidentDuplicate, presetFromScan, type ScanPreset } from '@/utils/scanPreset';
import { DEFAULT_COLORS } from '@/types/productVariant';
import PurchasePaidFrom, { Choice, NO_PURCHASE_PAYMENT, type PurchasePayment } from '@/components/finance/PurchasePaidFrom';
import { Colors, theme } from '@/constants/Colors';
import { useAuth } from '@/hooks/useAuth';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import { getCategories } from '@/services/categoryService';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { getGroupedProducts, getProductById } from '@/services/productService';
import { receivePurchase, type ReceivePurchaseResult } from '@/services/purchaseService';
import { getSupplierProducts, getSuppliers } from '@/services/supplierService';
import { useBrandingColors } from '@/store/brandingStore';
import { parseApiError } from '@/utils/apiError';
import { moneyInput, parseMoneyBr, toMoneyField } from '@/utils/cashMoney';
import { brToIso, dateToIso, maskDate, todayBr } from '@/utils/dateBr';
import { cleanEntryCode, formatEntryCodeInput } from '@/utils/entryCode';
import { formatCurrency } from '@/utils/format';
import { plural } from '@/utils/plural';
import { splitPurchase } from '@/utils/purchaseSplit';
import { clearReceiveDraft, loadReceiveDraft, saveReceiveDraft } from '@/utils/receiveDraftStore';
import {
  buildPayload, paymentFields, discountTotal, emptyDraft, extraPerPiece, groupsBySupplier, itemPieces, matchesName, norm, removeItem, similarByTypo,
  supplierKey, totals, upsertItem, type ReceiveDraft, type ReceiveItem, type SupplierRef,
} from '@/utils/receivePurchase';
import type { ProductGrouped, StockEntry, SupplierProduct } from '@/types';

type Step = 'home' | 'review' | 'done';
type Picker = { target: 'purchase' | 'piece'; after?: (s: SupplierRef) => void } | null;

const SKIP = { headers: { 'X-Skip-Loading': 'true' } };

export default function ReceberCompraRoute() {
  return (
    <FeatureGate feature="receberCompra">
      <ReceberCompra />
    </FeatureGate>
  );
}

function ReceberCompra() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const brand = useBrandingColors();
  // formulário: no notebook fica numa coluna de até 760 px (a largura toda, 1.100+ px, espalhava a busca e as listas)
  const wide = useDesktopContentStyle();
  const desktop = wide ? { ...wide, maxWidth: 760 } : undefined;
  const { user } = useAuth();
  const tenantId = user?.tenant_id;

  const [draft, setDraft] = useState<ReceiveDraft | null>(null);
  const [step, setStep] = useState<Step>('home');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [model, setModel] = useState<PieceModel | null>(null);
  const [pieceSupplier, setPieceSupplier] = useState<SupplierRef | null>(null);
  const [picker, setPicker] = useState<Picker>(null);
  const [localSuppliers, setLocalSuppliers] = useState<SupplierRef[]>([]);
  const [toast, setToast] = useState<{ msg: string; undo?: () => void } | null>(null);
  const [zeroNote, setZeroNote] = useState('');   // o que saiu da última peça por estar com 0 peça (o sistema não aceita estoque zerado)
  const [result, setResult] = useState<ReceivePurchaseResult | null>(null);
  const [labelNote, setLabelNote] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [freightText, setFreightText] = useState('');
  // de onde saíram as despesas da compra: a mesma conta da compra (padrão), outra conta, ou fora das contas do app
  const [freightFrom, setFreightFrom] = useState<'same' | 'outside' | number>('same');
  const [freightCash, setFreightCash] = useState(false);          // despesas: a gaveta paga primeiro e o banco escolhido paga o resto
  const [discountText, setDiscountText] = useState<Record<string, string>>({});
  const [pay, setPay] = useState<PurchasePayment>(NO_PURCHASE_PAYMENT);   // de onde saiu o dinheiro (Financeiro); fica na tela, não no rascunho
  const [scanSheet, setScanSheet] = useState(false);
  const [target, setTarget] = useState<StockEntry | null>(null);        // entrada que já existe: as peças entram nela, sem abrir outra
  const [entrySheet, setEntrySheet] = useState(false);
  const [cashFirst, setCashFirst] = useState(true);            // entrada paga por banco: a gaveta paga primeiro o que for novo
  const autoPicked = useRef(false);
  const [sessionSizes, setSessionSizes] = useState<string[]>([]);       // tamanhos digitados nesta compra (vão para o banco quando a compra for lançada)
  const [scanning, setScanning] = useState(false);
  const [scanPhase, setScanPhase] = useState<ScanPhase>('prepare');
  const [scanUpload, setScanUpload] = useState(0);
  const [scanSecs, setScanSecs] = useState(0);
  const [photoJob, setPhotoJob] = useState<{ done: number; total: number } | null>(null);   // enviando as fotos dos produtos novos
  const openedScan = useRef(false);
  const params = useLocalSearchParams<{ scan?: string; entry?: string; product?: string }>();
  const productParam = Number(params.product) || 0;               // vem do detalhe do produto ("Nova cor ou tamanho", "Dar entrada"): a folha da peça já abre
  const appliedProduct = useRef(false);
  const entryParam = Number(params.entry) || 0;                 // vem do detalhe da entrada: as peças entram nela
  const appliedEntry = useRef(false);
  const [aiPreset, setAiPreset] = useState<ScanPreset | null>(null);      // o que o Scanner IA sugeriu para a peça nova
  const [aiDup, setAiDup] = useState<{ product_id: number; product_name: string; preset: ScanPreset } | null>(null);
  const [dateText, setDateText] = useState('');       // data da compra em DD/MM/AAAA (a tela "Concluir compra" deixa mudar)
  const [opening, setOpening] = useState<number | null>(null);   // peça do fornecedor que está abrindo
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── rascunho: volta o que ficou no aparelho; salva a cada mudança
  useEffect(() => {
    let alive = true;
    loadReceiveDraft(tenantId).then((saved) => {
      if (!alive) return;
      const d = saved ?? emptyDraft({ name: '' }, dateToIso(new Date()));
      setDraft(d);
      setDateText(d.date.split('-').reverse().join('/'));
      setFreightText(d.freight > 0 ? toMoneyField(d.freight) : '');
      setDiscountText(Object.fromEntries(Object.entries(d.discounts).map(([k, v]) => [k, toMoneyField(v)])));
    });
    return () => { alive = false; };
  }, [tenantId]);

  useEffect(() => {
    if (draft && step !== 'done' && (draft.items.length > 0 || draft.supplier.name)) saveReceiveDraft(tenantId, draft);
  }, [draft, step, tenantId]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  // ── dados do servidor
  const { data: serverSuppliers = [] } = useQuery({ queryKey: ['suppliers'], queryFn: getSuppliers });
  // o que já foi comprado do fornecedor escolhido: aparece na tela sem precisar digitar
  const supplierId = draft?.supplier.id;
  const { data: boughtRaw = [] } = useQuery({
    queryKey: ['receber-fornecedor', supplierId],
    queryFn: () => getSupplierProducts(supplierId!),
    enabled: !!supplierId,
    staleTime: 60_000,
  });
  const bought = useMemo(
    () => [...boughtRaw].sort((a, b) => (b.purchase_count - a.purchase_count) || String(b.last_purchase_date).localeCompare(String(a.last_purchase_date))).slice(0, 20),
    [boughtRaw],
  );
  // só compras, direto do servidor (a lista geral trazia as 30 mais recentes de qualquer tipo e, na loja real, nenhuma compra)
  const entriesQ = useQuery({
    queryKey: ['receber-entradas'], queryFn: () => getPurchaseChoices(30), enabled: step === 'review', staleTime: 30_000,
  });
  const recentEntries = entriesQ.data ?? [];
  const entryChoices = useMemo(() => {
    const mine = norm(draft?.supplier.name);
    return recentEntries
      .filter((e) => e.is_active !== false && (e.entry_type === 'local' || e.entry_type === 'online'))
      .map((e) => ({ e, same: !!mine && norm(e.supplier_name) === mine }))
      // da mais nova para a mais antiga (pedido do Victor, 09/12/2026); o mesmo fornecedor só ganha a marca "mesmo fornecedor", não sobe na lista
      .sort((a, b) => String(b.e.entry_date).localeCompare(String(a.e.entry_date)) || b.e.id - a.e.id);
  }, [recentEntries, draft?.supplier.name]);
  // Uma entrada por dia: se já existe a de HOJE, a compra entra nela por padrão (um toque em "Compra nova" desfaz)
  useEffect(() => {
    if (step !== 'review' || autoPicked.current || target || !entryChoices.length || !draft) return;
    const today = dateToIso(new Date());
    const todays = entryChoices.filter((c) => String(c.e.entry_date).slice(0, 10) === today);
    if (!todays.length || draft.date !== today) return;
    autoPicked.current = true;
    setTarget((todays.find((c) => c.same) ?? todays[0]).e);                  // a de hoje do mesmo fornecedor; sem ela, a mais recente de hoje
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, entryChoices, draft?.date]);
  const { data: finance } = useQuery({ queryKey: ['finance'], queryFn: getFinanceOverview });
  const targetAcc = target?.paid_account_id ? finance?.accounts.find((a) => a.id === target.paid_account_id) : undefined;
  const gavetaAcc = finance?.accounts.find((a) => a.kind === 'cash');
  const canCashFirst = !!target && targetAcc?.kind === 'bank' && !!gavetaAcc;
  const suggested = entryChoices.find((c) => c.same && c.e.entry_date >= dateToIso(new Date(Date.now() - 2 * 86400000)));
  const { data: storeSizes = [] } = useQuery({ queryKey: ['store-sizes'], queryFn: getStoreSizes, staleTime: 60_000 });
  const sizeOptions = useMemo(() => [...new Set([...storeSizes, ...sessionSizes])], [storeSizes, sessionSizes]);
  const { data: categoriesRaw = [] } = useQuery({ queryKey: ['categories'], queryFn: getCategories });
  const categories = useMemo(() => categoriesRaw.filter((c) => c.is_active !== false), [categoriesRaw]);
  const { data: found = [], isFetching } = useQuery({
    queryKey: ['receber-busca', debounced],
    queryFn: () => getGroupedProducts({ search: debounced, limit: 30 }, SKIP),
    enabled: debounced.length >= 2,
    placeholderData: (previous) => previous,
    staleTime: 30_000,
  });
  const shortQuery = debounced.slice(0, 4);
  const { data: near = [] } = useQuery({
    queryKey: ['receber-busca-parecida', shortQuery],
    queryFn: () => getGroupedProducts({ search: shortQuery, limit: 30 }, SKIP),
    enabled: debounced.length >= 4 && found.length === 0 && !isFetching,
    staleTime: 30_000,
  });

  const suppliers: SupplierRef[] = useMemo(() => {
    const out: SupplierRef[] = serverSuppliers.filter((s) => s.is_active !== false).map((s) => ({ id: s.id, name: s.name, phone: s.phone ?? undefined, doc: s.cnpj ?? undefined }));
    for (const l of localSuppliers) if (!out.some((s) => supplierKey(s) === supplierKey(l) || norm(s.name) === norm(l.name))) out.push(l);
    return out;
  }, [serverSuppliers, localSuppliers]);

  // nova categoria dentro do cadastro: cria no servidor e já entra na lista da folha (só administrador e gerente; a frase vem pronta)
  const onCreateCategory = async (name: string) => {
    try {
      const created = await createCategory({ name } as any);
      queryClient.setQueryData(['categories'], (old: any) => [...(Array.isArray(old) ? old : []), created]);
      queryClient.invalidateQueries({ queryKey: ['categories'] });
      return { id: created.id, name: created.name };
    } catch (e: any) {
      const status = e?.status ?? e?.response?.status;
      throw new Error(status === 403 ? 'Só administrador ou gerente cria categoria nova. Escolha uma da lista ou peça a quem administra.' : (parseApiError(e) || 'Não consegui criar a categoria. Tente de novo.'));
    }
  };

  const catName = (id?: number | null) => categories.find((c) => c.id === id)?.name;

  // ── avisos com "Desfazer"
  const showToast = (msg: string, undo?: () => void) => {
    setToast({ msg, undo });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), undo ? 5500 : 3200);
  };
  useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current); }, []);

  // ── fornecedor
  const pickSupplier = (s: SupplierRef) => {
    const p = picker;
    setPicker(null);
    if (!s.id && !localSuppliers.some((l) => supplierKey(l) === supplierKey(s))) setLocalSuppliers((cur) => [...cur, s]);
    if (!p) return;
    if (p.target === 'purchase') setDraft((d) => (d ? { ...d, supplier: s } : d));
    else setPieceSupplier(s);
    p.after?.(s);
  };
  const ensureSupplier = (then: (s: SupplierRef) => void) => {
    if (draft?.supplier.name) return then(draft.supplier);
    setPicker({ target: 'purchase', after: then });
  };

  // ── abrir a folha da peça
  const openEdit = (item: ReceiveItem) => {
    setPieceSupplier(item.supplier);
    setModel(item.productId
      ? { kind: 'existing', productId: item.productId, name: item.name, variants: item.variants ?? [], categoryName: item.categoryName, lastCost: item.unitCost, basePrice: item.price, item }
      : { kind: 'new', name: item.name, variants: [], item });
  };
  const existingModel = (g: ProductGrouped): PieceModel => {
    const first = g.variants?.[0];
    return {
      kind: 'existing', productId: g.id, name: g.name,
      variants: (g.variants ?? []).map((v) => ({ id: v.id, color: v.color, size: v.size, price: v.price, cost_price: v.cost_price })),
      categoryName: catName(g.category_id), lastCost: Number(first?.cost_price ?? 0) || undefined, basePrice: Number(first?.price ?? g.min_price ?? 0) || undefined,
    };
  };
  // A MESMA peça pode ter vindo de fornecedores diferentes na mesma compra (cada um com o seu custo): uma linha por produto e fornecedor.
  const openExisting = (g: ProductGrouped) => {
    ensureSupplier((s) => {
      const already = draft?.items.find((i) => i.productId === g.id && supplierKey(i.supplier) === supplierKey(s));
      if (already) return openEdit(already);
      setPieceSupplier(s);
      setModel(existingModel(g));
    });
  };
  const openBought = async (sp: SupplierProduct) => {
    setOpening(sp.product_id);
    try {
      const list = await getGroupedProducts({ search: sp.product_name, limit: 30 }, SKIP);
      const g = list.find((x) => x.id === sp.product_id);
      if (g) openExisting(g); else showToast('Esta peça não está mais no catálogo.');
    } catch {
      showToast('Não consegui abrir a peça. Tente de novo.');
    } finally {
      setOpening(null);
    }
  };
  const addOtherSupplier = () => {
    const cur = model?.item;
    if (!cur || !cur.productId) return;
    const base: PieceModel = { kind: 'existing', productId: cur.productId, name: cur.name, variants: cur.variants ?? [], categoryName: cur.categoryName, lastCost: cur.unitCost, basePrice: cur.price };
    setModel(null);
    setPicker({
      target: 'piece',
      after: (s) => {
        const same = draft?.items.find((i) => i.productId === cur.productId && supplierKey(i.supplier) === supplierKey(s));
        if (same) return openEdit(same);
        setPieceSupplier(s);
        setModel(base);
      },
    });
  };
  const productConflict = (sup: SupplierRef, productId: number | undefined, key: string | undefined) =>
    !!productId && !!draft?.items.some((i) => i.productId === productId && i.key !== key && supplierKey(i.supplier) === supplierKey(sup));
  const openNew = (name: string, given?: ScanPreset) => {
    const already = draft?.items.find((i) => !i.productId && norm(i.name) === norm(name));
    if (already) return openEdit(already);
    // sugestão da IA vale só para a peça que ela leu (vem direto de quem acabou de escanear, sem esperar o estado atualizar)
    const ai = given ?? (aiPreset && norm(aiPreset.name) === norm(name) ? aiPreset : null);
    ensureSupplier((s) => {
      setPieceSupplier(s);
      setModel({
        kind: 'new', name, variants: [], lastCost: ai?.cost, basePrice: ai?.price,
        preset: ai ? { categoryId: ai.categoryId, color: ai.color, size: ai.size, photoUri: ai.photoUri, fromAi: true } : undefined,
      });
    });
  };

  // ── Scanner IA: foto da peça -> nome, categoria, cor, custo e preço sugeridos (a pessoa confere); quantidade é digitada
  const scanFrom = async (source: 'camera' | 'gallery') => {
    setScanSheet(false);
    try {
      if (Platform.OS !== 'web') {
        const ok = source === 'camera' ? await requestCameraPermissionFriendly() : await requestGalleryPermissionFriendly();
        if (!ok) return;
      }
      const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.6 };
      const picked = source === 'camera' ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
      if (picked.canceled || !picked.assets?.[0]) return;
      // a tela fica travada com o andamento: foto menor (mais rápido), envio medido de verdade, análise subindo devagar
      setScanning(true); setScanPhase('prepare'); setScanUpload(0); setScanSecs(0);
      const started = Date.now();
      let analyzingSince = 0;
      const tick = setInterval(() => {
        setScanSecs(Math.round((Date.now() - started) / 1000));
        // se o navegador não informar o andamento do envio, depois de 6 s a barra passa para "lendo" sozinha (não fica parada em 5%)
        if (!analyzingSince && Date.now() - started > 6000) { analyzingSince = Date.now(); setScanPhase('analyze'); }
      }, 400);
      try {
        const photo = picked.assets[0].uri;
        const small = await shrinkImageForScan(photo);
        setScanPhase('upload');
        const out = await scanProductImage(small, {
          checkDuplicates: true, suggestPrice: true,
          onUploadProgress: (loaded, total) => {
            if (total > 0) setScanUpload(Math.min(1, loaded / total));
            if (total > 0 && loaded >= total && !analyzingSince) { analyzingSince = Date.now(); setScanPhase('analyze'); }
          },
        });
        setScanPhase('done');
        if (!out.success || !out.data) { showToast(out.error || 'Não consegui ler a foto. Digite o nome da peça.'); return; }
        await finishScan(out.data, photo);
      } finally {
        clearInterval(tick);
      }
    } catch {
      showToast('Não consegui escanear agora. Digite o nome da peça.');
    } finally {
      setScanning(false);
    }
  };
  const finishScan = async (data: Parameters<typeof presetFromScan>[0], photo: string) => {
    {
      const preset = presetFromScan(data, DEFAULT_COLORS.map((c) => c.value), photo);
      if (!preset.name) { showToast('A IA não reconheceu a peça. Digite o nome dela.'); return; }
      setAiPreset(preset);
      setQuery('');
      const dup = confidentDuplicate(data);
      if (dup) { setAiDup({ product_id: dup.product_id, product_name: dup.product_name, preset }); return; }
      setAiDup(null);
      openNew(preset.name, preset);
    }
  };
  useEffect(() => {
    if (params.scan === '1' && draft && !openedScan.current) {
      openedScan.current = true;
      ensureSupplier(() => setScanSheet(true));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.scan, draft]);

  // Chegou do detalhe de uma entrada ("Produto novo" / "Produto já cadastrado"): a entrada já vem escolhida e o fornecedor dela, sem abrir outra
  useEffect(() => {
    if (!entryParam || !draft || appliedEntry.current) return;
    appliedEntry.current = true;
    autoPicked.current = true;
    getStockEntryById(entryParam)
      .then((e) => {
        setTarget(e);
        setDraft((d) => (d && !d.supplier.name && e.supplier_name ? { ...d, supplier: { id: e.supplier_id ?? undefined, name: e.supplier_name } } : d));
      })
      .catch(() => showToast('Não consegui abrir essa entrada. Você pode lançar como compra nova.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryParam, draft]);

  useEffect(() => {
    if (!productParam || !draft || appliedProduct.current) return;
    appliedProduct.current = true;
    getProductById(productParam, SKIP)
      .then((p) => openBought({ product_id: p.id, product_name: p.name } as SupplierProduct))
      .catch(() => showToast('Não consegui abrir essa peça. Digite o nome dela.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productParam, draft]);

  const aiSameAsExisting = async () => {
    if (!aiDup) return;
    const sp = { product_id: aiDup.product_id, product_name: aiDup.product_name } as SupplierProduct;
    setAiDup(null);
    await openBought(sp);
  };
  const aiIsAnother = () => {
    if (!aiDup) return;
    const preset = aiDup.preset;
    setAiDup(null);
    openNew(preset.name, preset);
  };

  const saveItem = (item: ReceiveItem, notice?: string) => {
    if (!draft) return;
    const before = draft;
    setDraft(upsertItem(draft, item));
    setModel(null);
    setQuery('');
    setZeroNote(notice ?? '');
    showToast(`${item.name} · ${plural(itemPieces(item), 'peça', 'peças')} na compra`, () => { setDraft(before); setZeroNote(''); });
  };
  const deleteItem = (key: string) => {
    if (!draft) return;
    const before = draft;
    const gone = draft.items.find((i) => i.key === key);
    setDraft(removeItem(draft, key));
    setModel(null);
    showToast(`${gone?.name ?? 'Peça'} saiu da compra`, () => setDraft(before));
  };

  // ── concluir
  const submit = useMutation({
    mutationFn: () => {
      const base = buildPayload(draft!);
      // entrada que já existe: data, tipo e a conta que pagou são os dela (desconto de fornecedor e "pago com" não vão no pedido)
      const freightFields = freightFrom === 'outside' ? { freight_outside: true } : typeof freightFrom === 'number' ? { freight_account_id: freightFrom, ...(freightCash ? { freight_with_cash: true } : {}) } : {};
      if (target) { const { entry_date: _d, supplier_discounts: _s, ...rest } = base as Record<string, unknown>; return receivePurchase({ ...rest, ...freightFields, entry_id: target.id, ...(canCashFirst && cashFirst ? { paid_with_cash: true } : {}) }); }
      return receivePurchase({ ...base, ...freightFields, ...paymentFields(pay) });
    },
    onSuccess: async (res) => {
      setSubmitError('');
      // fotos das peças novas: a compra já está gravada; cada foto sobe para o produto que nasceu com ela (trava a tela com o andamento)
      const withPhoto = (draft?.items ?? []).filter((i) => !i.productId && i.photoUri);
      let photoFails: string[] = [];
      if (withPhoto.length && res.new_products?.length) {
        setPhotoJob({ done: 0, total: withPhoto.length });
        for (let k = 0; k < withPhoto.length; k++) {
          const it = withPhoto[k];
          const prod = res.new_products.find((p) => norm(p.name) === norm(it.name));
          try {
            if (prod) await uploadProductImageWithFallback(prod.id, it.photoUri!); else photoFails.push(it.name);
          } catch { photoFails.push(it.name); }
          setPhotoJob({ done: k + 1, total: withPhoto.length });
        }
        setPhotoJob(null);
      }
      if (photoFails.length) showToast(`A foto de ${photoFails.join(', ')} não subiu. Mande em Produtos, Fotos.`);
      await clearReceiveDraft(tenantId);
      queryClient.invalidateQueries();
      queryClient.invalidateQueries({ queryKey: ['store-sizes'] });
      // o servidor já pôs uma etiqueta por peça na fila, na mesma transação da compra
      const queued = res.labels_queued ?? res.added_pieces ?? res.total_pieces;
      setLabelNote(res.replay ? '' : `${queued} etiqueta${queued === 1 ? '' : 's'} desta compra ${queued === 1 ? 'já está' : 'já estão'} na fila de impressão.`);
      setResult(res);
      setStep('done');
    },
    onError: (e) => setSubmitError(parseApiError(e) || 'Não consegui lançar a compra. Nada foi gravado. Tente de novo.'),
  });

  // ── dados da compra (tela "Concluir compra")
  const dateIso = brToIso(dateText);
  const dateError = !dateIso ? 'Data inválida. Use DD/MM/AAAA.' : dateIso > dateToIso(new Date()) ? 'A data da compra não pode ser no futuro.' : '';
  const onDateText = (v: string) => {
    const m = maskDate(v);
    setDateText(m);
    setSubmitError('');
    const iso = brToIso(m);
    if (iso && iso <= dateToIso(new Date())) setDraft((d) => (d ? { ...d, date: iso } : d));
  };
  const tryLaunch = () => {
    if (dateError) { setSubmitError(dateError); return; }
    submit.mutate();
  };

  const restart = () => {
    setResult(null);
    setLabelNote('');
    setSubmitError('');
    setQuery('');
    setFreightText('');
    setFreightFrom('same');
    setFreightCash(false);
    setDiscountText({});
    setPay(NO_PURCHASE_PAYMENT);
    setTarget(null);
    autoPicked.current = false;
    setDraft(emptyDraft(draft?.supplier ?? { name: '' }, dateToIso(new Date())));
    setDateText(todayBr());
    setStep('home');
  };

  if (!draft) {
    return <View style={styles.container}><PageHeader title="Receber compra" showBackButton backFallback="/(tabs)/more" /></View>;
  }

  const t = totals(draft);
  const hits = debounced.length >= 2 ? found : [];
  const typo = !hits.length ? similarByTypo(debounced, near) : [];
  const showResults = debounced.length >= 2;

  const entrySheetNode = (
      <BottomSheet visible={entrySheet} onDismiss={() => setEntrySheet(false)} title="Em qual entrada?" icon="layers-outline" tall
        subtitle="Da mais nova para a mais antiga">
        <View style={{ gap: 8 }} testID="entry-choices">
          {entriesQ.isLoading ? <ScreenLoader inline message="Carregando as entradas..." />
            : entriesQ.isError ? (
              <View style={{ gap: 8 }}>
                <Text style={[styles.cardText, { color: Colors.light.error }]}>{parseApiError(entriesQ.error) || 'Não consegui carregar as entradas.'}</Text>
                <AppButton variant="outlined" size="md" icon="refresh" label="Tentar de novo" onPress={() => entriesQ.refetch()} />
              </View>
            ) : entryChoices.length === 0 ? <Text style={styles.muted}>Nenhuma entrada de compra recente.</Text> : null}
          {entryChoices.map(({ e, same }) => (
            <TouchableOpacity key={e.id} style={styles.hit} accessibilityRole="button" accessibilityLabel={`Entrada ${e.entry_code}`}
              onPress={() => { setTarget(e); setEntrySheet(false); }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.name} numberOfLines={1}>{e.entry_code}</Text>
                <Text style={styles.muted} numberOfLines={1}>
                  {String(e.entry_date).slice(0, 10).split('-').reverse().join('/')} · {e.supplier_name} · {formatCurrency(Number(e.total_cost))}
                </Text>
                {same && <Text style={[styles.muted, { color: brand.primary, fontWeight: theme.fontWeight.semibold }]}>Mesmo fornecedor</Text>}
              </View>
              {target?.id === e.id ? <Ionicons name="checkmark-circle" size={22} color={brand.primary} /> : <Ionicons name="chevron-forward" size={18} color={Colors.light.textTertiary} />}
            </TouchableOpacity>
          ))}
        </View>
      </BottomSheet>
  );

  // ════════════════════════════ tela final ════════════════════════════
  if (step === 'done' && result) {
    // o que ESTA compra trouxe; servidor antigo sem os campos novos cai no total da entrada
    const pieces = result.added_pieces ?? result.total_pieces;
    const prods = result.added_products ?? result.products;
    const cost = result.added_cost ?? result.total_cost;
    return (
      <View style={styles.container}>
        <PageHeader title="Compra lançada" subtitle={result.entry_code} showBackButton backFallback="/(tabs)/more" />
        <ScrollView contentContainerStyle={[styles.content, desktop]}>
          <View style={styles.centerBox}>
            <View style={[styles.okIcon, { backgroundColor: Colors.light.successLight }]}>
              <Ionicons name="checkmark" size={34} color={Colors.light.success} />
            </View>
            <Text style={styles.big}>{pieces} peça{pieces === 1 ? '' : 's'} {result.added_to_existing ? 'lançada' + (pieces === 1 ? '' : 's') : 'no estoque'}</Text>
            <Text style={styles.muted}>{prods} produto{prods === 1 ? '' : 's'} · {formatCurrency(cost)} de mercadoria</Text>
            {!!result.added_to_existing && (
              <Text style={styles.muted}>A entrada agora tem {plural(result.total_pieces, 'peça', 'peças')} ({formatCurrency(result.total_cost)}).</Text>
            )}
            {result.replay && <Text style={styles.muted}>Esta compra já tinha sido lançada: nada foi duplicado.</Text>}
          </View>
          {!!labelNote && <View style={styles.card}><Text style={styles.cardText}>{labelNote}</Text></View>}
          <AppButton variant="primary" size="lg" fullWidth icon="print-outline" label={`Imprimir etiquetas (${result.labels_queued ?? pieces})`} onPress={() => router.push('/etiquetas/fila' as any)} />
          <AppButton variant="outlined" size="md" fullWidth label="Ver a compra" onPress={() => router.push(`/entries/${result.entry_id}` as any)} />
          <AppButton variant="outlined" size="md" fullWidth label="Receber outra compra" onPress={restart} />
        </ScrollView>
      </View>
    );
  }

  // ════════════════════════════ revisão ════════════════════════════
  if (step === 'review') {
    const groups = groupsBySupplier(draft);
    const extra = extraPerPiece(draft);
    return (
      <View style={styles.container}>
        <PageHeader title="Concluir compra" subtitle={`${groups.length} fornecedor${groups.length === 1 ? '' : 'es'}`} showBackButton onBack={() => setStep('home')} backFallback="/(tabs)/more" />
        <ScrollView contentContainerStyle={[styles.content, desktop]} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <View style={styles.rowBetween}>
              <Text style={styles.cardTitle}>{plural(t.products, 'produto', 'produtos')} · {plural(t.pieces, 'peça', 'peças')}</Text>
              <Text style={styles.big}>{formatCurrency(t.value)}</Text>
            </View>
            <Text style={styles.muted}>Mercadoria, pelo custo de cada peça</Text>
          </View>

          <View style={styles.card} testID="launch-into">
            <Text style={styles.cardTitle}>Lançar em</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <AppButton variant={target ? 'outlined' : 'primary'} size="md" fullWidth oneLine label="Compra nova" onPress={() => setTarget(null)} />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton variant={target ? 'primary' : 'outlined'} size="md" fullWidth oneLine label="Entrada existente" onPress={() => setEntrySheet(true)} />
              </View>
            </View>
            {!target && !!suggested && (
              <TouchableOpacity style={styles.hit} onPress={() => setTarget(suggested.e)} accessibilityRole="button" testID="suggest-entry"
                accessibilityLabel={`Juntar na entrada ${suggested.e.entry_code}`}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name} numberOfLines={2}>Juntar na entrada {suggested.e.entry_code}?</Text>
                  <Text style={styles.muted}>Mesmo fornecedor, de {String(suggested.e.entry_date).slice(0, 10).split('-').reverse().join('/')}: as peças entram nela, sem abrir outra entrada.</Text>
                </View>
                <Ionicons name="git-merge-outline" size={22} color={brand.primary} />
              </TouchableOpacity>
            )}
            {!!target && (
              <Text style={styles.muted} testID="target-note">
                {target.entry_code} · {String(target.entry_date).slice(0, 10).split('-').reverse().join('/')} · {target.supplier_name} · {formatCurrency(Number(target.total_cost))}. As peças entram nessa entrada{canCashFirst ? '.' : ', e o dinheiro continua saindo da conta dela.'}
              </Text>
            )}
            {canCashFirst && !!gavetaAcc && !!targetAcc && (
              <View style={{ gap: 8 }} testID="cash-first">
                <Text style={styles.cardTitle}>Quem paga as peças novas</Text>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1 }}><AppButton variant={cashFirst ? 'primary' : 'outlined'} size="md" fullWidth oneLine label={`${targetAcc.name} + Caixa`} onPress={() => setCashFirst(true)} /></View>
                  <View style={{ flex: 1 }}><AppButton variant={cashFirst ? 'outlined' : 'primary'} size="md" fullWidth oneLine label={`Só ${targetAcc.name}`} onPress={() => setCashFirst(false)} /></View>
                </View>
                <Text style={styles.muted}>
                  {cashFirst
                    ? `Sai ${formatCurrency(Math.min(Math.max(0, gavetaAcc.balance), t.value))} da Gaveta (ela tem ${formatCurrency(gavetaAcc.balance)}) e ${formatCurrency(Math.max(0, t.value - Math.max(0, gavetaAcc.balance)))} de ${targetAcc.name}.`
                    : `Sai ${formatCurrency(t.value)} de ${targetAcc.name}.`}
                </Text>
              </View>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Por fornecedor</Text>
            {groups.map((g) => (
              <View key={g.key} style={styles.group}>
                <View style={styles.rowBetween}>
                  <Text style={styles.name} numberOfLines={1}>{g.supplier.name}</Text>
                  <Text style={styles.name}>{formatCurrency(g.value)}</Text>
                </View>
                <Text style={styles.muted}>{plural(g.pieces, 'peça', 'peças')}</Text>
                {!target && <TextInput mode="outlined" dense label="Desconto deste fornecedor (opcional)" value={discountText[g.key] ?? ''} keyboardType="decimal-pad"
                  left={<TextInput.Affix text="R$" />} activeOutlineColor={brand.primary}
                  onChangeText={(v) => {
                    const m = moneyInput(v);
                    setDiscountText((cur) => ({ ...cur, [g.key]: m }));
                    setDraft((d) => (d ? { ...d, discounts: { ...d.discounts, [g.key]: parseMoneyBr(m) ?? 0 } } : d));
                  }} />}
              </View>
            ))}
          </View>

          <View style={styles.card}>
            <TextInput mode="outlined" label="Despesas da compra (opcional)" value={freightText} keyboardType="decimal-pad"
              left={<TextInput.Affix text="R$" />} activeOutlineColor={brand.primary}
              onChangeText={(v) => { const m = moneyInput(v); setFreightText(m); setDraft((d) => (d ? { ...d, freight: parseMoneyBr(m) ?? 0 } : d)); }} />
            <Text style={styles.muted}>
              {draft.freight > 0 || discountTotal(draft) > 0
                ? `O custo real de cada peça ${extra >= 0 ? 'sobe' : 'cai'} ${formatCurrency(Math.abs(extra))} (rateado ${t.pieces === 1 ? 'na 1 peça' : `nas ${t.pieces} peças`}).`
                : 'Passagem, alimentação, frete, embalagem: entram no custo de cada peça. Sem despesas nem desconto, o custo fica como digitado.'}
            </Text>
          </View>

          {!target && <PurchasePaidFrom asCard title="De onde saiu o dinheiro da mercadoria" value={pay} onChange={setPay} amount={Math.max(0, t.value - discountTotal(draft))} entryDate={draft.date} />}

          {/* despesas da compra (passagem, alimentação, frete) também saem de uma conta: antes não abatiam do banco */}
          {!!finance?.started && draft.freight > 0 && (() => {
            const sameAcc = target
              ? finance.accounts.find((a) => a.id === target.paid_account_id)
              : (!pay.outside && pay.accountId ? finance.accounts.find((a) => a.id === pay.accountId) : undefined);
            const chosen = freightFrom === 'same' ? sameAcc : typeof freightFrom === 'number' ? finance.accounts.find((a) => a.id === freightFrom) : undefined;
            const cashAcc = finance.accounts.find((a) => a.kind === 'cash');
            // gaveta + banco: a gaveta paga o que tiver e o banco o resto (a mesma conta do servidor, igual à da compra)
            const split = freightCash && chosen && cashAcc && chosen.kind === 'bank' ? splitPurchase(draft.freight, cashAcc.balance, chosen.balance) : null;
            return (
              <View style={styles.card} testID="freight-paid-from">
                <Text style={styles.cardTitle}>De onde saiu o dinheiro das despesas</Text>
                <View style={{ gap: 8 }}>
                  <Choice block on={freightFrom === 'same'} label={sameAcc ? `${sameAcc.name} · mesma da compra` : 'Mesma conta da compra'}
                    detail={sameAcc ? formatCurrency(sameAcc.balance) : undefined} negative={!!sameAcc && sameAcc.balance < 0}
                    a11y={sameAcc ? `Mesma conta da compra, ${sameAcc.name}, saldo ${formatCurrency(sameAcc.balance)}` : undefined}
                    onPress={() => { setFreightFrom('same'); setFreightCash(false); }} />
                  {finance.accounts.filter((a) => a.kind !== 'card' && a.id !== sameAcc?.id).map((a) => (
                    <Choice key={a.id} block on={freightFrom === a.id && !freightCash} label={a.name} detail={formatCurrency(a.balance)} negative={a.balance < 0}
                      onPress={() => { setFreightFrom(a.id); setFreightCash(false); }} />
                  ))}
                  {!!cashAcc && finance.accounts.filter((a) => a.kind === 'bank').map((b) => (
                    <Choice key={`cash-${b.id}`} block on={freightFrom === b.id && freightCash} label={`${b.name} + Caixa (gaveta)`}
                      a11y={`Despesas pagas com o dinheiro do caixa e o resto de ${b.name}`}
                      onPress={() => { setFreightFrom(b.id); setFreightCash(true); }} />
                  ))}
                  <Choice block on={freightFrom === 'outside'} label="Não saiu das contas do app" onPress={() => { setFreightFrom('outside'); setFreightCash(false); }} />
                </View>
                <Text style={styles.muted}>
                  {split && chosen ? (split.cash > 0
                      ? `Sai ${formatCurrency(split.cash)} da Gaveta (tudo o que ela tem para isto)${split.bank > 0 ? ` e ${formatCurrency(split.bank)} de ${chosen.name}` : ''}.`
                      : `A gaveta está sem dinheiro: sai tudo de ${chosen.name} (${formatCurrency(split.bank)}).`)
                    : chosen ? `Sai ${formatCurrency(draft.freight)} de ${chosen.name}.`
                    : freightFrom === 'outside' ? 'Não desconta de nenhuma conta (pago com dinheiro que não é da loja). Fica em despesas sem conta: dá para escolher a conta depois, em Despesas.'
                    : 'A compra ainda não tem conta: as despesas também ficam sem conta até você escolher.'}
                </Text>
              </View>
            );
          })()}

          {!target && <View style={styles.card}>
            <Text style={styles.cardTitle}>Dados da compra</Text>
            <TextInput mode="outlined" dense label="Nome da entrada (opcional)" value={draft.entryCode ?? ''} autoCapitalize="characters"
              placeholder={`COMPRA-${draft.date.replace(/-/g, '')}`} activeOutlineColor={brand.primary}
              onChangeText={(v) => setDraft((d) => (d ? { ...d, entryCode: formatEntryCodeInput(v) } : d))}
              onBlur={() => setDraft((d) => (d ? { ...d, entryCode: cleanEntryCode(d.entryCode ?? '') } : d))} />
            <TextInput mode="outlined" dense label="Data da compra" value={dateText} keyboardType="number-pad" placeholder="DD/MM/AAAA"
              activeOutlineColor={brand.primary} error={!!dateError} onChangeText={onDateText} />
            {!!dateError && <Text style={[styles.muted, { color: Colors.light.error }]}>{dateError}</Text>}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <AppButton variant={draft.entryType === 'online' ? 'outlined' : 'primary'} size="md" fullWidth label="Compra no local"
                  onPress={() => setDraft((d) => (d ? { ...d, entryType: 'local' } : d))} />
              </View>
              <View style={{ flex: 1 }}>
                <AppButton variant={draft.entryType === 'online' ? 'primary' : 'outlined'} size="md" fullWidth label="Compra online"
                  onPress={() => setDraft((d) => (d ? { ...d, entryType: 'online' } : d))} />
              </View>
            </View>
            <TextInput mode="outlined" dense label="Observação (opcional)" value={draft.notes ?? ''} multiline activeOutlineColor={brand.primary}
              onChangeText={(v) => setDraft((d) => (d ? { ...d, notes: v } : d))} />
          </View>}

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Etiquetas</Text>
            <Text style={styles.muted}>As peças chegaram sem etiqueta: ao lançar, o app põe uma etiqueta para cada peça, com o código dela, na fila de impressão.</Text>
          </View>

          {!!submitError && (
            <View style={[styles.card, { borderColor: Colors.light.error }]}>
              <Text style={[styles.cardText, { color: Colors.light.error }]}>{submitError}</Text>
            </View>
          )}
          <AppButton variant="primary" size="lg" fullWidth label="Lançar no estoque" loading={submit.isPending} onPress={tryLaunch} />
          <Text style={styles.hint}>Nada entra no estoque antes deste botão. Se der erro, nada fica gravado e você pode tentar de novo.</Text>
        </ScrollView>
        {entrySheetNode}
      </View>
    );
  }

  // O que a pessoa já lançou nesta compra vem PRIMEIRO: é o trabalho dela. O histórico do fornecedor é só atalho e fica abaixo.
  // Enquanto ela digita, o resultado da busca fica logo sob o campo e este cartão desce para depois dele.
  const thisPurchase = draft.items.length > 0 ? (
    <View style={styles.card} testID="this-purchase">
      <View style={styles.rowBetween}>
        <Text style={styles.cardTitle}>Nesta compra</Text>
        <Text style={styles.muted}>{plural(t.products, 'produto', 'produtos')} · {plural(t.pieces, 'peça', 'peças')}</Text>
      </View>
      {draft.items.map((it) => (
        <TouchableOpacity key={it.key} style={styles.line} onPress={() => openEdit(it)} accessibilityRole="button" accessibilityLabel={`Editar ${it.name}`}>
          <View style={[styles.thumb, { backgroundColor: brand.primary + '14' }]}>
            <Text style={[styles.thumbText, { color: brand.primary }]}>{it.name.trim()[0]?.toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.name} numberOfLines={1}>{it.name}{!it.productId ? '  · nova' : ''}</Text>
            <Text style={styles.muted} numberOfLines={2}>{it.supplier.name} · {linesText(it)}</Text>
          </View>
          <Text style={styles.name}>{itemPieces(it)} un</Text>
        </TouchableOpacity>
      ))}
    </View>
  ) : null;

  // ════════════════════════════ início ════════════════════════════
  return (
    <View style={styles.container}>
      <PageHeader title="Receber compra" subtitle={draft.date === dateToIso(new Date()) ? `Hoje, ${todayBr().slice(0, 5)}` : draft.date.split('-').reverse().join('/')} showBackButton backFallback={entryParam ? `/entries/${entryParam}` : productParam ? `/products/${productParam}` : '/(tabs)/more'} />
      <ScrollView contentContainerStyle={[styles.content, desktop, { paddingBottom: 130 }]} keyboardShouldPersistTaps="handled">
        {!!target && (
          <View style={[styles.card, { borderColor: brand.primary }]} testID="entry-banner">
            <Text style={styles.cardTitle}>As peças entram na entrada {target.entry_code.replace(/-/g, '‑')}</Text>
            <Text style={styles.muted}>
              {String(target.entry_date).slice(0, 10).split('-').reverse().join('/')} · {target.supplier_name} · {formatCurrency(Number(target.total_cost))}. Nenhuma entrada nova é aberta.
            </Text>
            <AppButton variant="text" size="sm" label="Lançar como compra nova" onPress={() => setTarget(null)} />
          </View>
        )}
        <View>
          <Text style={styles.label}>Comprando de</Text>
          <TouchableOpacity style={styles.supplierRow} onPress={() => setPicker({ target: 'purchase' })} accessibilityRole="button" accessibilityLabel="Trocar fornecedor">
            <Text style={[styles.name, !draft.supplier.name && { color: Colors.light.textTertiary }]} numberOfLines={1}>{draft.supplier.name || 'Escolher o fornecedor'}</Text>
            <Ionicons name="chevron-down" size={18} color={Colors.light.textSecondary} />
          </TouchableOpacity>
        </View>

        {!!zeroNote && (
          <View style={styles.zeroNote} accessibilityRole="alert" accessibilityLiveRegion="polite">
            <Ionicons name="alert-circle" size={18} color={Colors.light.warningDarker} />
            <Text style={styles.zeroNoteText}>{zeroNote}</Text>
            <AppButton variant="text" size="sm" label="Entendi" onPress={() => setZeroNote('')} />
          </View>
        )}

        <View>
          <Text style={styles.label}>Qual peça chegou?</Text>
          <View style={[styles.search, { borderColor: brand.primary }]}>
            <Ionicons name="search-outline" size={20} color={Colors.light.textTertiary} />
            <RNTextInput style={styles.searchInput} value={query} onChangeText={setQuery} placeholder="Digite o nome da peça"
              placeholderTextColor={Colors.light.textTertiary} autoCorrect={false} accessibilityLabel="Qual peça chegou?" />
            {query.length > 0 && (
              <TouchableOpacity onPress={() => setQuery('')} accessibilityLabel="Limpar busca" hitSlop={8}>
                <Ionicons name="close-circle" size={18} color={Colors.light.textTertiary} />
              </TouchableOpacity>
            )}
          </View>
          <View style={{ marginTop: 8 }}>
            <AppButton variant="outlined" size="md" fullWidth icon="scan-outline" label={scanning ? 'Lendo a foto...' : 'Escanear peça com IA'}
              loading={scanning} disabled={scanning} onPress={() => ensureSupplier(() => setScanSheet(true))} />
          </View>
        </View>

        {!!aiDup && (
          <View style={[styles.card, { backgroundColor: Colors.light.warningLight, borderColor: Colors.light.warning }]} testID="ai-duplicate">
            <Text style={[styles.cardText, { color: Colors.light.warningDark }]}>
              A IA achou uma peça parecida já cadastrada: <Text style={styles.strong}>{aiDup.product_name}</Text>. É a mesma peça?
            </Text>
            <AppButton variant="primary" size="md" fullWidth label="É a mesma: lançar nela" onPress={aiSameAsExisting} />
            <AppButton variant="outlined" size="md" fullWidth label={`É outra: cadastrar “${aiDup.preset.name}”`} onPress={aiIsAnother} />
          </View>
        )}

        {showResults && (
          <View style={{ gap: 8 }}>
            {!hits.length && typo.length > 0 && (
              <View style={[styles.card, { backgroundColor: Colors.light.warningLight, borderColor: Colors.light.warning }]}>
                <Text style={[styles.cardText, { color: Colors.light.warningDark }]}>Já existe <Text style={styles.strong}>{typo[0].name}</Text>. É a mesma peça? Toque nela para não cadastrar duas vezes.</Text>
              </View>
            )}
            {(hits.length ? hits : typo).map((g) => {
              const first = g.variants?.[0];
              return (
                <TouchableOpacity key={g.id} style={styles.hit} onPress={() => openExisting(g)} accessibilityRole="button" accessibilityLabel={`Peça ${g.name}`}>
                  <View style={[styles.thumb, { backgroundColor: brand.primary + '14' }]}>
                    <Text style={[styles.thumbText, { color: brand.primary }]}>{g.name.trim()[0]?.toUpperCase()}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.name} numberOfLines={1}>{g.name}</Text>
                    <Text style={styles.muted} numberOfLines={1}>
                      Já cadastrada · {g.total_stock} em estoque{first?.cost_price ? ` · último custo ${formatCurrency(Number(first.cost_price))}` : ''}
                    </Text>
                    {draft.items.some((i) => i.productId === g.id) && (
                      <Text style={[styles.muted, { color: brand.primary }]} numberOfLines={1}>
                        Já está na compra: {draft.items.filter((i) => i.productId === g.id).map((i) => `${i.supplier.name} (${itemPieces(i)})`).join(', ')}
                      </Text>
                    )}
                  </View>
                  <Text style={[styles.badge, { color: brand.primary }]}>cadastrada</Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity style={[styles.hit, styles.hitNew, { borderColor: brand.primary }]} onPress={() => openNew(debounced)} accessibilityRole="button"
              accessibilityLabel={`Cadastrar ${debounced} como peça nova`}>
              <View style={[styles.thumb, { backgroundColor: brand.primary + '14' }]}><Ionicons name="add" size={22} color={brand.primary} /></View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.name} numberOfLines={2}>Cadastrar “{debounced}” como peça nova</Text>
                <Text style={styles.muted}>Você preenche aqui mesmo, sem sair da compra</Text>
              </View>
            </TouchableOpacity>
          </View>
        )}

        {!showResults && thisPurchase}

        {!showResults && bought.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Já comprou de {draft.supplier.name}</Text>
            <Text style={styles.muted}>Toque na peça que chegou. Para outra peça, digite o nome acima.</Text>
            {bought.map((sp) => {
              const inPurchase = draft.items.filter((i) => i.productId === sp.product_id);
              return (
                <TouchableOpacity key={sp.product_id} style={styles.line} disabled={opening !== null} onPress={() => openBought(sp)}
                  accessibilityRole="button" accessibilityLabel={`Peça ${sp.product_name}`}>
                  <View style={[styles.thumb, { backgroundColor: brand.primary + '14' }]}>
                    <Text style={[styles.thumbText, { color: brand.primary }]}>{sp.product_name.trim()[0]?.toUpperCase()}</Text>
                  </View>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={styles.name} numberOfLines={1}>{sp.product_name}</Text>
                    <Text style={styles.muted} numberOfLines={1}>
                      Último custo {formatCurrency(Number(sp.last_unit_cost))} · {sp.purchase_count} compra{sp.purchase_count === 1 ? '' : 's'}
                    </Text>
                    {inPurchase.length > 0 && (
                      <Text style={[styles.muted, { color: brand.primary }]} numberOfLines={1}>Já está nesta compra ({inPurchase.reduce((n, i) => n + itemPieces(i), 0)} un)</Text>
                    )}
                  </View>
                  {opening === sp.product_id ? <ActivityIndicator size="small" color={brand.primary} /> : <Ionicons name="add-circle-outline" size={22} color={brand.primary} />}
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        {!draft.items.length ? (query.trim() ? null : (
          <View style={styles.card}><Text style={[styles.cardText, { textAlign: 'center', color: Colors.light.textSecondary }]}>
            {bought.length > 0 ? 'Nada lançado ainda. Toque numa peça acima ou digite o nome.' : 'Nada lançado ainda. Digite o nome da primeira peça que chegou.'}
          </Text></View>
        )) : (showResults ? thisPurchase : null)}
      </ScrollView>

      <View style={styles.bar}>
        <View style={desktop}>
          <AppButton variant="primary" size="lg" fullWidth disabled={!draft.items.length}
            label="Concluir compra" detail={draft.items.length ? `${plural(t.pieces, 'peça', 'peças')} · ${formatCurrency(t.value)}` : undefined}
            onPress={() => { setSubmitError(''); setStep('review'); }} />
          <Text style={styles.hint}>Salvo sozinho como rascunho neste aparelho.</Text>
        </View>
      </View>

      {!!toast && (
        <View style={styles.toast} accessibilityLiveRegion="polite">
          <Text style={styles.toastText} numberOfLines={2}>{toast.msg}</Text>
          {!!toast.undo && (
            <TouchableOpacity onPress={() => { toast.undo?.(); setToast(null); }} accessibilityRole="button" accessibilityLabel="Desfazer" style={styles.toastUndo}>
              <Text style={styles.toastUndoText}>Desfazer</Text>
            </TouchableOpacity>
          )}
        </View>
      )}

      <BottomSheet visible={scanSheet} onDismiss={() => setScanSheet(false)} title="Escanear peça com IA" icon="scan-outline"
        subtitle="A IA lê a foto e sugere nome, categoria, cor e preço. Você confere antes de lançar.">
        <View style={{ gap: 10 }}>
          <AppButton variant="primary" size="lg" fullWidth icon="camera-outline" label="Tirar foto" onPress={() => scanFrom('camera')} />
          <AppButton variant="outlined" size="lg" fullWidth icon="images-outline" label="Escolher da galeria" onPress={() => scanFrom('gallery')} />
          <Text style={styles.muted}>Fotografe a peça inteira, com boa luz. A quantidade de cada tamanho você digita na próxima tela.</Text>
        </View>
      </BottomSheet>

      {entrySheetNode}

      <ProgressOverlay
        visible={scanning || !!photoJob}
        title={photoJob ? 'Enviando as fotos' : 'Lendo a foto da peça'}
        phase={photoJob ? `Foto ${Math.min(photoJob.done + 1, photoJob.total)} de ${photoJob.total}` : SCAN_PHASE_TEXT[scanPhase]}
        progress={photoJob ? photoJob.done / Math.max(1, photoJob.total) : scanPercent(scanPhase, scanUpload, scanPhase === 'analyze' ? scanSecs : 0)}
        seconds={photoJob ? undefined : scanSecs}
        hint={photoJob ? 'Fique na tela até terminar.' : 'Fique na tela: a IA leva alguns segundos.'}
      />

      <PieceSheet
        onCreateCategory={onCreateCategory}
        knownSizeOptions={sizeOptions}
        onNewSize={(sz) => {
          setSessionSizes((cur) => (cur.includes(sz) ? cur : [...cur, sz]));
          // guarda no banco AGORA, não só quando a compra for lançada (some o medo de perder o tamanho criado)
          addStoreSize(sz).then(() => queryClient.invalidateQueries({ queryKey: ['store-sizes'] })).catch(() => showToast('Não consegui guardar o tamanho agora. Ele vale nesta compra.'));
        }}
        model={model}
        categories={categories}
        supplier={pieceSupplier ?? draft.supplier}
        onPickSupplier={() => setPicker({ target: 'piece' })}
        onSave={saveItem}
        onDelete={deleteItem}
        onDismiss={() => setModel(null)}
        onAddOtherSupplier={addOtherSupplier}
        conflict={productConflict}
      />
      <SupplierSheet
        visible={!!picker}
        onDismiss={() => setPicker(null)}
        suppliers={suppliers}
        current={picker?.target === 'piece' ? (pieceSupplier ?? draft.supplier) : draft.supplier}
        onPick={pickSupplier}
        title={picker?.target === 'piece' ? 'De quem veio esta peça?' : 'De quem você está comprando?'}
      />
    </View>
  );
}

function linesText(it: ReceiveItem): string {
  const byColor = new Map<string, string[]>();
  for (const l of it.lines) {
    const c = l.color ?? 'Sem cor';
    byColor.set(c, [...(byColor.get(c) ?? []), `${l.size ?? 'Único'}×${l.quantity}`]);
  }
  return [...byColor.entries()].map(([c, parts]) => `${c} ${parts.join(' ')}`).join(' · ');
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.light.background },
  content: { padding: 16, paddingBottom: 48, gap: 14 },
  label: { fontSize: 13, fontWeight: theme.fontWeight.semibold, color: Colors.light.textSecondary, marginBottom: 6 },
  card: { backgroundColor: Colors.light.card, borderRadius: 16, padding: 14, borderWidth: 1, borderColor: Colors.light.border, gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  cardText: { fontSize: 14, lineHeight: 20, color: Colors.light.text },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  big: { fontSize: 22, fontWeight: theme.fontWeight.bold, color: Colors.light.text },
  muted: { fontSize: 12, color: Colors.light.textSecondary },
  strong: { fontWeight: theme.fontWeight.bold },
  name: { fontSize: 15, fontWeight: theme.fontWeight.semibold, color: Colors.light.text },
  badge: { fontSize: 12, fontWeight: theme.fontWeight.bold },
  hint: { fontSize: 12, color: Colors.light.textSecondary, textAlign: 'center' },
  supplierRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 14, borderWidth: 1.5, borderColor: Colors.light.border, borderRadius: 12, backgroundColor: Colors.light.card },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 52, paddingHorizontal: 14, borderWidth: 2, borderRadius: 14, backgroundColor: Colors.light.card },
  searchInput: { flex: 1, height: 52, fontSize: 16, color: Colors.light.text, outlineStyle: 'none' } as any,
  zeroNote: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: 12, borderRadius: 12, backgroundColor: Colors.light.warningLight, borderWidth: 1, borderColor: Colors.light.warningDark },
  zeroNoteText: { flex: 1, minWidth: 200, fontSize: 13, fontWeight: theme.fontWeight.semibold, color: Colors.light.warningDarker },

  hit: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, padding: 10, borderWidth: 1.5, borderColor: Colors.light.border, borderRadius: 14, backgroundColor: Colors.light.card },
  hitNew: { borderStyle: 'dashed' },
  thumb: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  thumbText: { fontSize: 17, fontWeight: theme.fontWeight.bold },
  line: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: 1, borderTopColor: Colors.light.border },
  group: { gap: 6, paddingTop: 8, borderTopWidth: 1, borderTopColor: Colors.light.border },
  bar: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 16, paddingBottom: 20, gap: 6, backgroundColor: Colors.light.background, borderTopWidth: 1, borderTopColor: Colors.light.border },
  centerBox: { alignItems: 'center', gap: 6, paddingVertical: 12 },
  okIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center' },
  toast: { position: 'absolute', left: 16, right: 16, bottom: 112, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: 12, borderRadius: 14, backgroundColor: Colors.light.text },
  toastText: { flex: 1, fontSize: 14, color: Colors.light.background, fontWeight: theme.fontWeight.medium },
  toastUndo: { minHeight: 36, paddingHorizontal: 8, justifyContent: 'center' },
  toastUndoText: { fontSize: 14, fontWeight: theme.fontWeight.bold, color: Colors.light.background, textDecorationLine: 'underline' },
});
