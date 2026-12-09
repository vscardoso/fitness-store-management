/**
 * WizardStep1 - Identificar Produto
 *
 * Opções: Scanner IA | Manual | Catálogo
 * Reutiliza lógica do useAIScanner via useProductWizard
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  FlatList,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Text, Button, TextInput, Card, ProgressBar, Chip } from 'react-native-paper';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import * as MediaLibrary from 'expo-media-library';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useRouter } from 'expo-router';
import type { UseProductWizardReturn } from '@/hooks/useProductWizard';
import type { IdentifyMethod } from '@/types/wizard';
import type { Category, Product, DuplicateMatch } from '@/types';
import CategoryPickerModal from '@/components/ui/CategoryPickerModal';
import { dismissKeyboard } from '@/utils/dismissKeyboard';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { capitalizeWords } from '@/utils/format';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { checkProductName } from '@/services/productService';
import { useScrollBleed } from '@/hooks/useLayout';
import { plural } from '@/utils/plural';

interface WizardStep1Props {
  wizard: UseProductWizardReturn;
  categories: Category[];
  onNext: () => void;
}

export default function WizardStep1({
  wizard,
  categories: categoriesProp,
  onNext,
}: WizardStep1Props) {
  // PC: a rolagem ocupa a largura toda (barra na borda da janela), conteúdo na coluna
  const bleed = useScrollBleed();
  // Guard defensivo: garante que categories é sempre um array
  const categories = Array.isArray(categoriesProp) ? categoriesProp : [];
  const { state } = wizard;
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const router = useRouter();
  const [categoryModalVisible, setCategoryModalVisible] = useState(false);
  const [isSavingToGallery, setIsSavingToGallery] = useState(false);

  const [galleryDialog, setGalleryDialog] = useState<{
    visible: boolean; title: string; message: string; type: 'success' | 'danger' | 'warning';
  }>({ visible: false, title: '', message: '', type: 'success' });

  // Guardrails para seleção de duplicado
  const [isLoadingDuplicate, setIsLoadingDuplicate] = useState(false);
  // Nome igual ao de um produto da loja: pergunta antes de seguir (evita #001 e #002 iguais)
  const [existing, setExisting] = useState<{ id: number; name: string; code: string | null } | null>(null);
  const handleNext = async () => {
    const name = (state.productData.name || '').trim();
    if (name) {
      try {
        const check = await checkProductName(name);
        if (check.exists && check.product) {
          setExisting(check.product);
          return;
        }
      } catch {
        // sem resposta: o passo 2 e o servidor conferem de novo
      }
    }
    onNext();
  };
  const duplicateSelectInProgressRef = React.useRef(false);

  const renderPrimaryAction = (
    label: string,
    onPress: () => void,
    options?: { icon?: keyof typeof Ionicons.glyphMap; disabled?: boolean; style?: any }
  ) => (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.8}
      disabled={options?.disabled}
      style={[styles.gradientActionButton, options?.style, options?.disabled && styles.gradientActionButtonDisabled]}
    >
      <LinearGradient
        colors={brandingColors.gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.gradientActionButtonContent}
      >
        {options?.icon ? <Ionicons name={options.icon} size={18} color={Colors.light.white} /> : null}
        <Text style={styles.gradientActionButtonText}>{label}</Text>
      </LinearGradient>
    </TouchableOpacity>
  );

  // ── BLOCO BLINDADO ────────────────────────────────────────────────────────────
  // O auto-avanço para Step 2 ao selecionar um produto similar foi REMOVIDO daqui.
  // A navegação agora é feita diretamente dentro de selectDuplicateProduct no hook
  // (via currentStep: 'confirm' no setState), eliminando a dependência frágil de
  // state.duplicates.length > 0 e o loop de volta (back → Step1 → onNext() loop).
  // NÃO reintroduzir um useEffect de auto-avanço aqui sem revisar o hook primeiro.
  // ─────────────────────────────────────────────────────────────────────────────

  // Guardrails para seleção de duplicado com prevenção de double-click
  const handleSelectDuplicate = useCallback((productId: number) => {
    // Invariant 1: Já há um carregamento em progresso
    if (duplicateSelectInProgressRef.current || isLoadingDuplicate) {
      return; // Ignora cliques adicionais (prevenção de double-click)
    }

    // Invariant 2: ProductId válido
    if (!productId || productId <= 0) {
      console.warn('[WizardStep1] ProductId inválido:', productId);
      return;
    }

    // Invariant 3: Verifique se o produto tem um sku (sanidade)
    const selectedDup = state.duplicates.find((d: DuplicateMatch) => d.product_id === productId);
    if (!selectedDup) {
      console.warn('[WizardStep1] Duplicado não encontrado na lista:', productId);
      return;
    }

    // Tudo OK — marca como em progresso e chama a função
    duplicateSelectInProgressRef.current = true;
    setIsLoadingDuplicate(true);

    wizard.selectDuplicateProduct(productId);
    // Note: O useEffect monitorará createdProduct e resetará os flags quando navegar
  }, [wizard, state.duplicates, isLoadingDuplicate]);

  // Função para salvar foto na galeria (usa ConfirmDialog local)
  const saveToGallery = async () => {
    if (!state.capturedImage) return;

    try {
      setIsSavingToGallery(true);

      const { status } = await MediaLibrary.requestPermissionsAsync();
      if (status !== 'granted') {
        setGalleryDialog({
          visible: true,
          title: 'Permissao Necessaria',
          message: 'Precisamos de acesso a galeria para salvar a foto.',
          type: 'warning',
        });
        return;
      }

      await MediaLibrary.saveToLibraryAsync(state.capturedImage);
      setGalleryDialog({
        visible: true,
        title: 'Sucesso',
        message: 'Foto salva na galeria!',
        type: 'success',
      });
    } catch (error) {
      console.error('Erro ao salvar na galeria:', error);
      setGalleryDialog({
        visible: true,
        title: 'Erro',
        message: 'Nao foi possivel salvar a foto.',
        type: 'danger',
      });
    } finally {
      setIsSavingToGallery(false);
    }
  };

  // Renderiza seleção de método
  const renderMethodSelection = () => (
    <View style={styles.methodContainer}>
      <Text style={styles.sectionTitle}>Como deseja cadastrar?</Text>

      <View style={styles.methodButtons}>
        {/* Scanner IA */}
        <TouchableOpacity
          style={[
            styles.methodButton,
            state.identifyMethod === 'scanner' && { borderColor: brandingColors.primary },
          ]}
          onPress={() => wizard.selectMethod('scanner')}
          activeOpacity={0.8}
        >
          <LinearGradient
            colors={state.identifyMethod === 'scanner'
              ? [brandingColors.primary, brandingColors.secondary]
              : [Colors.light.surfaceMuted, Colors.light.surfaceMuted]}
            style={styles.methodButtonGradient}
          >
            <Ionicons
              name="scan"
              size={32}
              color={state.identifyMethod === 'scanner' ? Colors.light.white : brandingColors.primary}
            />
            <Text style={[
              styles.methodButtonText,
              state.identifyMethod === 'scanner' && styles.methodButtonTextActive,
            ]}>
              Scanner IA
            </Text>
            <Text style={[
              styles.methodButtonSubtext,
              state.identifyMethod === 'scanner' && styles.methodButtonSubtextActive,
            ]}>
              Foto do produto
            </Text>
          </LinearGradient>
        </TouchableOpacity>

        {/* Manual */}
        <TouchableOpacity
          style={[
            styles.methodButton,
            state.identifyMethod === 'manual' && { borderColor: brandingColors.primary },
          ]}
          onPress={() => wizard.selectMethod('manual')}
          activeOpacity={0.8}
        >
          <View style={[
            styles.methodButtonContent,
            state.identifyMethod === 'manual' && { backgroundColor: brandingColors.primary + '15' },
          ]}>
            <Ionicons
              name="pencil"
              size={32}
              color={state.identifyMethod === 'manual' ? brandingColors.primary : Colors.light.textSecondary}
            />
            <Text style={[
              styles.methodButtonText,
              state.identifyMethod === 'manual' && { color: brandingColors.primary },
            ]}>
              Manual
            </Text>
            <Text style={styles.methodButtonSubtext}>
              Digitar dados
            </Text>
          </View>
        </TouchableOpacity>
      </View>

      {/* Produto que já existe: não cadastra de novo, só dá entrada (compra) dele, em entrada nova ou já aberta */}
      <Text style={{ fontSize: 15, fontWeight: '700', color: Colors.light.text, marginTop: 20 }}>Produto já cadastrado</Text>
      <Text style={{ fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary, marginTop: 2 }}>
        Comprou de novo um produto que já existe? Dê entrada dele sem cadastrar outra vez.
      </Text>
      {[
        { icon: 'add-circle-outline', title: 'Em uma entrada nova', sub: 'Cria a entrada e já lança o produto', to: '/entries/add', label: 'Produto já cadastrado: em uma entrada nova' },
        { icon: 'layers-outline', title: 'Em uma entrada existente', sub: 'Abra a entrada e toque em "Produto já cadastrado"', to: '/entries', label: 'Produto já cadastrado: em uma entrada existente' },
      ].map((row) => (
        <TouchableOpacity
          key={row.to}
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10, padding: 14, borderRadius: 14,
            borderWidth: 1, borderColor: brandingColors.primary + '55', backgroundColor: brandingColors.primary + '0F',
          }}
          onPress={() => router.push(row.to as any)}
          activeOpacity={0.8}
          accessibilityLabel={row.label}
        >
          <Ionicons name={row.icon as any} size={22} color={brandingColors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: Colors.light.text }}>{row.title}</Text>
            <Text style={{ fontSize: 12, lineHeight: 17, color: Colors.light.textSecondary, marginTop: 2 }}>{row.sub}</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={Colors.light.textSecondary} />
        </TouchableOpacity>
      ))}
    </View>
  );

  // Renderiza interface do scanner
  const renderScanner = () => {
    // Estado inicial - botões de captura
    if (!state.capturedImage && !state.isAnalyzing) {
      return (
        <View style={styles.scannerContainer}>
          <View style={styles.illustrationContainer}>
            <LinearGradient
              colors={[brandingColors.primary + '20', brandingColors.secondary + '20']}
              style={styles.illustrationGradient}
            >
              <Ionicons name="camera" size={60} color={brandingColors.primary} />
            </LinearGradient>
          </View>

          <Text style={styles.scannerTitle}>Capture o produto</Text>
          <Text style={styles.scannerSubtitle}>
            A IA vai identificar automaticamente os dados
          </Text>

          <View style={styles.captureButtons}>
            {renderPrimaryAction('Tirar Foto', wizard.takePhoto, {
              icon: 'camera-outline',
              style: styles.captureButton,
            })}

            {renderPrimaryAction('Galeria', wizard.pickFromGallery, {
              icon: 'images-outline',
              style: styles.captureButton,
            })}
          </View>

          {/* Dicas */}
          <View style={styles.tipsContainer}>
            <Text style={styles.tipsTitle}>Dicas:</Text>
            <View style={styles.tipRow}>
              <Ionicons name="sunny-outline" size={14} color={Colors.light.textSecondary} />
              <Text style={styles.tipText}>Boa iluminação</Text>
            </View>
            <View style={styles.tipRow}>
              <Ionicons name="expand-outline" size={14} color={Colors.light.textSecondary} />
              <Text style={styles.tipText}>Produto centralizado</Text>
            </View>
          </View>
        </View>
      );
    }

    // Estado de análise
    if (state.isAnalyzing) {
      return (
        <View style={styles.analyzingContainer}>
          {state.capturedImage && (
            <Image
              source={{ uri: state.capturedImage }}
              style={styles.previewImage}
              resizeMode="cover"
            />
          )}
          <View style={styles.analyzingOverlay}>
            <ActivityIndicator size={56} color={Colors.light.white} />
            <Text style={styles.analyzingText}>Analisando...</Text>
            <ProgressBar indeterminate color={Colors.light.white} style={styles.progressBar} />
          </View>
        </View>
      );
    }

    // Resultado da análise
    if (state.scanResult) {
      return (
        <View style={styles.resultContainer}>
          {state.capturedImage && (
            <View style={styles.resultImageContainer}>
              <Image
                source={{ uri: state.capturedImage }}
                style={styles.resultImage}
                resizeMode="cover"
              />
              <View style={styles.imageButtonsContainer}>
                <TouchableOpacity
                  style={styles.imageActionButton}
                  onPress={saveToGallery}
                  disabled={isSavingToGallery}
                >
                  <Ionicons
                    name={isSavingToGallery ? "hourglass" : "download-outline"}
                    size={20}
                    color={Colors.light.white}
                  />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.imageActionButton}
                  onPress={wizard.retakePhoto}
                >
                  <Ionicons name="camera-reverse" size={20} color={Colors.light.white} />
                </TouchableOpacity>
              </View>
            </View>
          )}

          {/* Badges de status */}
          <View style={styles.badgesRow}>
            <View style={[styles.badge, { backgroundColor: Colors.light.success + '20' }]}>
              <Ionicons name="checkmark-circle" size={14} color={Colors.light.success} />
              <Text style={[styles.badgeText, { color: Colors.light.success }]}>
                Identificado
              </Text>
            </View>
            <View style={[styles.badge, { backgroundColor: brandingColors.primary + '20' }]}>
              <Ionicons name="analytics" size={14} color={brandingColors.primary} />
              <Text style={[styles.badgeText, { color: brandingColors.primary }]}>
                {Math.round(state.scanResult.confidence * 100)}% confiança
              </Text>
            </View>
          </View>

          {/* Preview dos dados */}
          <Card style={styles.previewCard}>
            <Card.Content>
              <Text style={styles.previewName}>{state.scanResult.name}</Text>
              <Text style={styles.previewSku}>SKU: {state.scanResult.suggested_sku}</Text>
              <Text style={[styles.previewCategory, { color: brandingColors.primary }]}>{state.scanResult.suggested_category}</Text>
            </Card.Content>
          </Card>

          {/* Painel de duplicados expandido */}
          {state.duplicates.length > 0 && (
            <View style={styles.duplicatesCard}>
              <View style={styles.duplicatesHeader}>
                <View style={styles.duplicatesIconContainer}>
                  <Ionicons name="alert-circle" size={20} color={Colors.light.warning} />
                </View>
                <View style={styles.duplicatesHeaderText}>
                  <Text style={styles.duplicatesTitle}>
                    {plural(state.duplicates.length, 'produto similar', 'produtos similares')}
                  </Text>
                  <Text style={styles.duplicatesSubtitle}>
                    Já existe no catálogo. Deseja usar um deles?
                  </Text>
                </View>
              </View>

              {state.duplicates.map((dup) => (
                <View key={dup.product_id} style={styles.duplicateItem}>
                  <View style={styles.duplicateInfo}>
                    <Text style={styles.duplicateName} numberOfLines={1}>
                      {dup.product_name}
                    </Text>
                    <Text style={styles.duplicateMeta}>
                      SKU: {dup.sku} • {Math.round(dup.similarity_score * 100)}% similar
                    </Text>
                  </View>

                  <View style={styles.duplicateActions}>
                    <TouchableOpacity
                      style={[
                        styles.duplicateActionBtn,
                        { backgroundColor: brandingColors.primary + '15' },
                        isLoadingDuplicate && styles.duplicateActionBtnDisabled,
                      ]}
                      onPress={() => handleSelectDuplicate(dup.product_id)}
                      disabled={isLoadingDuplicate}
                    >
                      <Ionicons name="git-branch-outline" size={20} color={brandingColors.primary} />
                      <Text style={[styles.duplicateActionText, { color: brandingColors.primary }]}>
                        Usar Similar
                      </Text>
                    </TouchableOpacity>
                  </View>
                </View>
              ))}

              <View style={styles.duplicatesFooter}>
                <Ionicons name="information-circle" size={14} color={Colors.light.info} />
                <Text style={styles.duplicatesFooterText}>
                  Ou continue abaixo para criar um produto novo
                </Text>
              </View>
            </View>
          )}

          {renderPrimaryAction(
            state.duplicates.length > 0 ? 'Criar Novo Mesmo Assim' : 'Revisar Dados',
            onNext,
            { icon: 'arrow-forward-outline', style: styles.nextButton }
          )}
        </View>
      );
    }

    // Erro
    if (state.analyzeError) {
      return (
        <View style={styles.errorContainer}>
          <Ionicons name="alert-circle" size={48} color={Colors.light.error} />
          <Text style={styles.errorText}>{String(state.analyzeError || 'Erro desconhecido')}</Text>
          {renderPrimaryAction('Tentar Novamente', wizard.retakePhoto, { icon: 'refresh-outline' })}
        </View>
      );
    }

    return null;
  };

  // Renderiza formulário manual
  const renderManualForm = () => {
    const selectedCategory = categories.find(c => c.id === state.productData.category_id);

    return (
      <View style={styles.manualContainer}>
        <Text style={styles.manualTitle}>Dados Básicos</Text>
        <Text style={styles.manualSubtitle}>
          Preencha o mínimo para avançar. Você poderá completar depois.
        </Text>

        <TextInput
          label="Nome do Produto *"
          value={state.productData.name || ''}
          onChangeText={(text) => wizard.setManualData({ name: capitalizeWords(text) })}
          autoCapitalize="words"
          mode="outlined"
          style={styles.input}
          placeholder="Ex: Legging Fitness Preta"
        />

        <TouchableOpacity
          style={styles.categoryButton}
          onPress={() => { dismissKeyboard(); setCategoryModalVisible(true); }}
        >
          <View style={styles.categoryButtonContent}>
            <Ionicons
              name="grid-outline"
              size={20}
              color={selectedCategory ? brandingColors.primary : Colors.light.textTertiary}
            />
            <Text style={selectedCategory ? styles.categoryText : styles.categoryPlaceholder}>
              {selectedCategory?.name || 'Selecionar categoria *'}
            </Text>
            <Ionicons name="chevron-forward" size={20} color={Colors.light.textTertiary} />
          </View>
        </TouchableOpacity>

        {renderPrimaryAction('Continuar', handleNext, {
          icon: 'arrow-forward-outline',
          style: styles.nextButton,
          disabled: !state.productData.name || !state.productData.category_id,
        })}

        <CategoryPickerModal
          allowCreate
          visible={categoryModalVisible}
          categories={categories}
          selectedId={state.productData.category_id}
          onSelect={(category) => {
            wizard.setManualData({ category_id: category.id });
            setCategoryModalVisible(false);
          }}
          onDismiss={() => setCategoryModalVisible(false)}
        />
      </View>
    );
  };


  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior="padding"
      keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
    >
      <ScrollView
        style={[styles.scrollView, bleed.scrollStyle]}
        contentContainerStyle={[styles.content, bleed.contentStyle]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        showsVerticalScrollIndicator={false}
        automaticallyAdjustKeyboardInsets={true}
      >
        {/* Seleção de método */}
        {renderMethodSelection()}

        {/* Interface específica do método */}
        {state.identifyMethod === 'scanner' && renderScanner()}
        {state.identifyMethod === 'manual' && renderManualForm()}

        {/* ConfirmDialog para galeria (saveToGallery) */}
        <ConfirmDialog
          visible={!!existing}
          type="warning"
          icon="copy-outline"
          title="Este produto já existe"
          message={existing ? `Já existe "${existing.name}"${existing.code ? ` (${existing.code})` : ''}. Quer usar o mesmo e lançar o estoque nele?` : ''}
          confirmText="Usar o mesmo"
          cancelText="Mudar o nome"
          onConfirm={() => {
            const id = existing!.id;
            setExisting(null);
            wizard.selectDuplicateProduct(id);   // direto: handleSelectDuplicate só aceita os parecidos do Scanner IA
          }}
          onCancel={() => setExisting(null)}
        />
        <ConfirmDialog
          visible={galleryDialog.visible}
          title={galleryDialog.title}
          message={galleryDialog.message}
          type={galleryDialog.type}
          confirmText="OK"
          cancelText=""
          onConfirm={() => setGalleryDialog(d => ({ ...d, visible: false }))}
          onCancel={() => setGalleryDialog(d => ({ ...d, visible: false }))}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.white,
  },
  scrollView: {
    flex: 1,
  },
  content: {
    padding: theme.spacing.md,
    paddingBottom: 40,
  },
  methodContainer: {
    marginBottom: theme.spacing.lg,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: theme.spacing.md,
    textAlign: 'center',
  },
  methodButtons: {
    flexDirection: 'row',
    gap: theme.spacing.md,
  },
  methodButton: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  methodButtonActive: {
    borderColor: brand,
  },
  methodButtonGradient: {
    paddingVertical: theme.spacing.lg,
    paddingHorizontal: theme.spacing.md,
    alignItems: 'center',
    gap: 8,
  },
  methodButtonContent: {
    paddingVertical: theme.spacing.lg,
    paddingHorizontal: theme.spacing.md,
    alignItems: 'center',
    gap: 8,
    backgroundColor: Colors.light.surfaceMuted,
    borderRadius: 14,
  },
  methodButtonContentActive: {
    backgroundColor: brand + '15',
  },
  methodButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.light.text,
  },
  methodButtonTextActive: {
    color: Colors.light.white,
  },
  methodButtonTextManual: {
    color: brand,
  },
  methodButtonSubtext: {
    fontSize: 12,
    color: Colors.light.textSecondary,
  },
  methodButtonSubtextActive: {
    color: 'rgba(255,255,255,0.8)',
  },

  // Scanner
  scannerContainer: {
    alignItems: 'center',
    paddingVertical: theme.spacing.xl,
  },
  illustrationContainer: {
    marginBottom: theme.spacing.lg,
  },
  illustrationGradient: {
    width: 120,
    height: 120, // altura-fixa-ok: círculo decorativo com ícone
    borderRadius: 60,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scannerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: 8,
  },
  scannerSubtitle: {
    fontSize: 14,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    marginBottom: theme.spacing.lg,
  },
  captureButtons: {
    flexDirection: 'row',
    gap: theme.spacing.md,
    marginBottom: theme.spacing.xl,
  },
  captureButton: {
    flex: 1,
  },
  tipsContainer: {
    backgroundColor: Colors.light.backgroundSecondary,
    padding: theme.spacing.md,
    borderRadius: 12,
    width: '100%',
  },
  tipsTitle: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.text,
    marginBottom: 8,
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  tipText: {
    fontSize: 12,
    color: Colors.light.textSecondary,
  },

  // Analyzing
  analyzingContainer: {
    height: 300, // altura-fixa-ok: moldura da foto em análise
    borderRadius: 16,
    overflow: 'hidden',
    position: 'relative',
  },
  previewImage: {
    width: '100%',
    height: '100%',
  },
  analyzingOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  analyzingText: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.light.white,
  },
  progressBar: {
    width: 200,
    height: 4,
    borderRadius: 2,
  },

  // Result
  resultContainer: {
    gap: theme.spacing.md,
  },
  resultImageContainer: {
    height: 180,
    borderRadius: 16,
    overflow: 'hidden',
    position: 'relative',
  },
  resultImage: {
    width: '100%',
    height: '100%',
  },
  imageButtonsContainer: {
    position: 'absolute',
    top: 12,
    right: 12,
    flexDirection: 'row',
    gap: 8,
  },
  imageActionButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgesRow: {
    flexDirection: 'row',
    gap: 8,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  previewCard: {
    borderRadius: 12,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  previewName: {
    fontSize: 16,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: 4,
  },
  previewSku: {
    fontSize: 13,
    color: Colors.light.textSecondary,
    fontFamily: 'monospace',
    marginBottom: 4,
  },
  previewCategory: {
    fontSize: 13,
    color: brand,
    fontWeight: '500',
  },
  // Duplicates Card
  duplicatesCard: {
    borderRadius: 16,
    backgroundColor: Colors.light.card,
    borderWidth: 1,
    borderColor: Colors.light.warning + '50',
    padding: theme.spacing.md,
  },
  duplicatesHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    marginBottom: theme.spacing.md,
  },
  duplicatesIconContainer: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Colors.light.warning + '20',
    alignItems: 'center',
    justifyContent: 'center',
  },
  duplicatesHeaderText: {
    flex: 1,
  },
  duplicatesTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: 2,
  },
  duplicatesSubtitle: {
    fontSize: 13,
    color: Colors.light.textSecondary,
  },
  duplicateItem: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: Colors.light.white,
    padding: theme.spacing.sm,
    borderRadius: 12,
    marginBottom: 8,
    borderWidth: 1,
    borderColor: Colors.light.border,
  },
  duplicateInfo: {
    flex: 1,
  },
  duplicateName: {
    fontSize: 14,
    fontWeight: '600',
    color: Colors.light.text,
    marginBottom: 2,
  },
  duplicateMeta: {
    fontSize: 12,
    color: Colors.light.textSecondary,
  },
  duplicateActions: {
    flexDirection: 'row',
    gap: 8,
  },
  duplicateActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: brand + '15',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
  },
  duplicateActionBtnDisabled: {
    opacity: 0.6,
  },
  duplicateActionText: {
    fontSize: 13,
    fontWeight: '600',
    color: brand,
  },
  // Confirmação inline de quantidade
  inlineConfirm: {
    marginTop: 10,
    backgroundColor: Colors.light.backgroundSecondary,
    borderRadius: 10,
    padding: 10,
    gap: 8,
  },
  inlineConfirmLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: Colors.light.text,
  },
  inlineQtyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  qtyBtn: {
    width: 32,
    minHeight: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: Colors.light.border,
    backgroundColor: Colors.light.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyInput: {
    flex: 1,
    minHeight: 36,
    borderWidth: 1,
    borderColor: Colors.light.border,
    borderRadius: 8,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '700',
    color: Colors.light.text,
    backgroundColor: Colors.light.card,
    paddingHorizontal: 8,
  },
  inlineBtns: {
    flexDirection: 'row',
    gap: 8,
  },
  inlineConfirmBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 8,
  },
  inlineConfirmBtnText: {
    fontSize: 13,
    fontWeight: '700',
    color: Colors.light.white,
  },
  inlineCancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: Colors.light.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineCancelBtnText: {
    fontSize: 13,
    color: Colors.light.textSecondary,
  },

  duplicatesFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: Colors.light.border,
  },
  duplicatesFooterText: {
    fontSize: 12,
    color: Colors.light.info,
    flex: 1,
  },
  nextButton: {
    marginTop: theme.spacing.md,
  },
  gradientActionButton: {
    borderRadius: theme.borderRadius.lg,
    overflow: 'hidden',
    ...theme.shadows.sm,
  },
  gradientActionButtonDisabled: {
    opacity: 0.5,
  },
  gradientActionButtonContent: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: theme.spacing.md,
  },
  gradientActionButtonText: {
    fontSize: 14,
    fontWeight: '700',
    color: Colors.light.white,
  },

  // Error
  errorContainer: {
    alignItems: 'center',
    gap: theme.spacing.md,
    paddingVertical: theme.spacing.xl,
  },
  errorText: {
    fontSize: 14,
    color: Colors.light.error,
    textAlign: 'center',
  },

  // Manual Form
  manualContainer: {
    marginTop: theme.spacing.lg,
  },
  manualTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: Colors.light.text,
    marginBottom: 8,
  },
  manualSubtitle: {
    fontSize: 13,
    color: Colors.light.textSecondary,
    marginBottom: theme.spacing.lg,
  },
  input: {
    marginBottom: theme.spacing.md,
    backgroundColor: Colors.light.white,
  },
  categoryButton: {
    borderWidth: 1.5,
    borderColor: Colors.light.border,
    borderRadius: 12,
    backgroundColor: Colors.light.white,
    marginBottom: theme.spacing.md,
  },
  categoryButtonContent: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: theme.spacing.md,
    minHeight: 56,
    gap: 12,
  },
  categoryText: {
    flex: 1,
    fontSize: 16,
    color: Colors.light.text,
    fontWeight: '600',
  },
  categoryPlaceholder: {
    flex: 1,
    fontSize: 16,
    color: Colors.light.textTertiary,
  },

});
