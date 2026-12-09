/**
 * Product Wizard - Fluxo unificado de criação de produtos
 *
 * 3 etapas:
 * 1. Identificar - Scanner IA ou Manual
 * 2. Confirmar - Revisar e editar dados
 * 3. Entrada - Vincular a entrada de estoque
 */

import React, { useEffect, useCallback, useRef } from 'react';
import {
  View,
  StyleSheet,
  StatusBar,
  TouchableOpacity,
  BackHandler,
  Platform,
  AccessibilityInfo,
  Animated,
} from 'react-native';
import { Text } from 'react-native-paper';
import { LinearGradient } from 'expo-linear-gradient';
import { HelpIconButton } from '@/components/help/HelpHost';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Redirect, useRouter, useLocalSearchParams, useNavigation, useFocusEffect } from 'expo-router';
import { FEATURES } from '@/constants/features';
import { peekPresetEntry } from '@/utils/presetEntry';
import { trailMark, trailReport } from '@/utils/navTrail';
import { clearWizardCompleted, markWizardCompleted, PRODUCT_LIST_ROUTE, wasWizardJustCompleted } from '@/utils/wizardGuard';
import { Colors, theme } from '@/constants/Colors';
import { useBrandingColors } from '@/store/brandingStore';
import { useCategories } from '@/hooks';
import useBackToList from '@/hooks/useBackToList';
import { useProductWizard } from '@/hooks/useProductWizard';
import type { IdentifyMethod } from '@/types/wizard';
import WizardStepper from '@/components/products/WizardStepper';
import WizardStep1 from '@/components/products/WizardStep1';
import WizardStep2 from '@/components/products/WizardStep2';
import WizardStep3 from '@/components/products/WizardStep3';
import WizardComplete from '@/components/products/WizardComplete';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { logError } from '@/services/debugLog';
import { useDesktopContentStyle } from '@/hooks/useLayout';

/**
 * Com a chave `receberCompra` ligada (ambiente de teste), "Novo produto" abre a tela única Receber compra. Só o cadastro
 * "puro" é desviado: o que chega com parâmetros (Scanner IA, volta de uma entrada) ou de dentro de uma entrada
 * (botão "Produto novo", que guarda a entrada em presetEntry) continua no assistente.
 */
export default function ProductWizardRoute() {
  const routeParams = useLocalSearchParams();
  const keys = Object.keys(routeParams).filter((k) => k !== 'from');
  const plain = keys.length === 0;
  const scannerOnly = keys.length === 1 && routeParams.method === 'scanner';   // botão Scanner IA do + e da lista: abre a Receber compra já na leitura da foto
  if (FEATURES.receberCompra && peekPresetEntry() == null) {
    if (plain) return <Redirect href={'/receber' as any} />;
    if (scannerOnly) return <Redirect href={'/receber?scan=1' as any} />;
  }
  return <ProductWizardScreen />;
}

function ProductWizardScreen() {
  const desktopColumn = useDesktopContentStyle();
  const router = useRouter();
  const { goBack } = useBackToList('/(tabs)/products');
  const brandingColors = useBrandingColors();
  const params = useLocalSearchParams<{
    method?: string;
    /** Dados pré-preenchidos do scanner IA (JSON string com campos do produto) */
    prefillData?: string;
    // Params de retorno do entries/add ou entries/index (entrada existente)
    returnFromEntry?: string;
    createdEntryId?: string;
    createdEntryCode?: string;
    createdEntryQuantity?: string;
    createdEntrySupplier?: string;
    createdProductData?: string; // Dados do produto para restaurar
    restoreStep?: string;
    restoreProductData?: string;
  }>();
  const { categories } = useCategories();
  const wizard = useProductWizard();
  const { state } = wizard;
  const restoreFromRoute = wizard.restoreFromRoute;
  const handleEntryCreated = wizard.handleEntryCreated;

  const [showExitDialog, setShowExitDialog] = React.useState(false);
  const [showSkipEntryDialog, setShowSkipEntryDialog] = React.useState(false);
  const [reduceMotionEnabled, setReduceMotionEnabled] = React.useState(false);
  const contentOpacity = React.useRef(new Animated.Value(1)).current;
  const contentTranslateY = React.useRef(new Animated.Value(0)).current;
  const lastRestoreKeyRef = React.useRef<string | null>(null);
  const lastEntryReturnKeyRef = React.useRef<string | null>(null);

  useEffect(() => {
    let mounted = true;

    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) {
          setReduceMotionEnabled(enabled);
        }
      })
      .catch(() => {});

    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotionEnabled);

    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (reduceMotionEnabled) {
      contentOpacity.setValue(1);
      contentTranslateY.setValue(0);
      return;
    }

    contentOpacity.setValue(0);
    contentTranslateY.setValue(10);

    Animated.parallel([
      Animated.timing(contentOpacity, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
      Animated.timing(contentTranslateY, {
        toValue: 0,
        duration: 200,
        useNativeDriver: true,
      }),
    ]).start();
  }, [state.currentStep, reduceMotionEnabled, contentOpacity, contentTranslateY]);

  // Se veio com method=scanner, já inicia no modo scanner
  useEffect(() => {
    if (params.method === 'scanner' && !state.identifyMethod) {
      wizard.selectMethod('scanner');
    }

    // Se veio com prefillData (scanner editManually), pular Step 1 e ir direto ao Step 2
    if (params.prefillData && !state.identifyMethod) {
      try {
        const data = JSON.parse(params.prefillData);
        wizard.selectMethod('manual');
        wizard.setManualData(data);
        wizard.goToStep('confirm');
      } catch (e) {
        logError('Wizard', 'Erro ao parsear prefillData', e);
        wizard.selectMethod('manual');
      }
    }
  }, [params.method, params.prefillData]);

  // Restaurar etapa ao voltar da tela de entrada (mantendo fluxo no wizard)
  useEffect(() => {
    if (!params.restoreStep) return;

    const restoreKey = `${params.restoreStep}|${params.restoreProductData || ''}`;
    if (lastRestoreKeyRef.current === restoreKey) return;
    lastRestoreKeyRef.current = restoreKey;

    const step = params.restoreStep as any;
    if (step === 'identify' || step === 'confirm' || step === 'entry' || step === 'complete') {
      let restoreProduct: any = undefined;
      if (params.restoreProductData) {
        try {
          restoreProduct = JSON.parse(params.restoreProductData);
        } catch (e) {
          logError('Wizard', 'Erro ao parsear restoreProductData', e);
        }
      }
      restoreFromRoute(step, restoreProduct);
    }
  }, [params.restoreStep, params.restoreProductData, restoreFromRoute]);

  // Processar retorno do entries/add ou entries/index (entrada existente)
  useEffect(() => {
    if (params.returnFromEntry === 'true' && params.createdEntryId) {
      const returnKey = [
        params.createdEntryId,
        params.createdEntryCode || '',
        params.createdEntryQuantity || '',
        params.createdEntrySupplier || '',
        params.createdProductData || '',
      ].join('|');
      if (lastEntryReturnKeyRef.current === returnKey) return;
      lastEntryReturnKeyRef.current = returnKey;

      // Restaurar dados do produto se vier de entrada existente
      let productData = null;
      if (params.createdProductData) {
        try {
          productData = JSON.parse(params.createdProductData);
        } catch (e) {
          logError('Wizard', 'Erro ao parsear createdProductData', e);
        }
      }

      handleEntryCreated(
        {
          id: parseInt(params.createdEntryId, 10),
          code: params.createdEntryCode || '',
          quantity: parseInt(params.createdEntryQuantity || '1', 10),
          supplier: params.createdEntrySupplier,
        },
        productData // Passar dados do produto para restaurar
      );
    }
  }, [
    params.returnFromEntry,
    params.createdEntryId,
    params.createdEntryCode,
    params.createdEntryQuantity,
    params.createdEntrySupplier,
    params.createdProductData,
    handleEntryCreated,
  ]);

  // Handle hardware back button
  useEffect(() => {
    const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
      handleBack();
      return true;
    });

    return () => backHandler.remove();
  }, [state.isDirty, state.currentStep]);

  // iOS: no resumo o gesto de voltar (arrastar da borda) fica desligado
  const navigation = useNavigation();
  useEffect(() => {
    navigation.setOptions({ gestureEnabled: state.currentStep !== 'complete' });
  }, [navigation, state.currentStep]);

  // Passo antigo do assistente reaparecendo por baixo do resumo (voltar do iPhone): cadastro já concluído, vai para a lista de produtos
  const firstFocusRef = useRef(true);
  useFocusEffect(
    useCallback(() => {
      // A primeira vez que a tela ganha foco é abertura normal (cadastro novo): quem trata é o efeito de montagem
      if (firstFocusRef.current) {
        firstFocusRef.current = false;
        return;
      }
      if (wasWizardJustCompleted() && !params.returnFromEntry && state.currentStep !== 'complete') {
        trailReport(`trava: passo antigo do assistente (${state.currentStep}) reapareceu depois do cadastro concluído; indo para a lista de produtos`);
        wizard.resetWizard();
        router.replace(PRODUCT_LIST_ROUTE as any);
      }
    }, [params.returnFromEntry, state.currentStep])
  );

  const leaveSummary = useCallback(() => {
    // A marca de "cadastro concluído" fica: no navegador o histórico ainda volta para telas antigas (passo 3) e elas
    // se fecham sozinhas lendo essa marca. Ela só some quando se abre um cadastro novo.
    trailReport('voltar no resumo (gesto/botão/navegador): indo para a lista de produtos');
    wizard.resetWizard();
    router.replace(PRODUCT_LIST_ROUTE as any);
  }, [wizard]);

  // Chegou no resumo: daqui em diante voltar nunca reabre um passo anterior (nem pelo gesto do iPhone, que
  // recria a tela num passo antigo, sempre com os dados desse passo na rota). Tela aberta de novo "do zero"
  // (menu, botão Novo produto) é outro cadastro e segue normal.
  useEffect(() => {
    if (state.currentStep === 'complete') {
      markWizardCompleted();
      trailMark('resumo exibido');
    }
  }, [state.currentStep]);

  useEffect(() => {
    if (!wasWizardJustCompleted()) return;
    if (params.restoreStep || params.restoreProductData) {
      clearWizardCompleted();
      wizard.resetWizard();
      router.replace(PRODUCT_LIST_ROUTE as any);
    } else if (state.currentStep !== 'complete') {
      clearWizardCompleted(); // abriu o cadastro do zero: é um produto novo
    }
  }, []);

  // No navegador, o botão Voltar do próprio navegador também não pode reabrir um passo anterior
  // (o iPhone em tela cheia também usa o histórico do navegador: o arrastar da borda dispara este evento)
  const leaveSummaryRef = useRef(leaveSummary);
  leaveSummaryRef.current = leaveSummary;
  useEffect(() => {
    if (state.currentStep !== 'complete' || Platform.OS !== 'web' || typeof window === 'undefined') return;
    // Uma só entrada "sentinela" por chegada ao resumo: o primeiro voltar cai nela e leva para a lista de produtos
    window.history.pushState({ wizardSummary: true }, '');
    const onPop = () => leaveSummaryRef.current();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [state.currentStep]);

  const handleBack = useCallback(async () => {
    // Back sempre volta para o passo anterior do fluxo.
    if (state.currentStep === 'identify') {
      // No primeiro passo, confirma saída em vez de navegar direto para home.
      setShowExitDialog(true);
      return;
    }

    // Se está em outro step, volta para o anterior
    if (state.currentStep === 'confirm') {
      wizard.goToStep('identify');
      return;
    }

    // Se está no Step 3 (produto já criado), confirmar antes de pular a entrada
    if (state.currentStep === 'entry') {
      if (!state.createdProduct) {
        wizard.goToStep('confirm');
        return;
      }
      setShowSkipEntryDialog(true);
      return;
    }

    // Resumo: o produto e a entrada já foram gravados, então voltar NUNCA reabre o passo anterior
    // (daria a impressão de poder refazer ou duplicar). Sai do assistente e vai para a lista de produtos.
    if (state.currentStep === 'complete') {
      leaveSummary();
      return;
    }
  }, [state.currentStep, wizard, goBack]);

  const handleStepPress = useCallback((targetStep: 'identify' | 'confirm' | 'entry' | 'complete') => {
    if (state.currentStep === 'complete') return;
    if (targetStep === state.currentStep) {
      // Refresh explícito do Step 3 para reidratar contexto sem reset destrutivo.
      if (targetStep === 'entry') {
        restoreFromRoute('entry', state.createdProduct ?? state.productData);
      }
      return;
    }

    if (targetStep === 'identify') {
      wizard.goToStep('identify');
      return;
    }

    if (targetStep === 'confirm') {
      if (state.identifyMethod || state.productData?.name) {
        wizard.goToStep('confirm');
      }
      return;
    }

    if (targetStep === 'entry') {
      if (state.createdProduct) {
        wizard.goToStep('entry');
      }
      return;
    }

    if (targetStep === 'complete' && state.linkedEntry) {
      wizard.goToStep('complete');
    }
  }, [state.currentStep, state.identifyMethod, state.productData, state.createdProduct, state.linkedEntry, wizard, restoreFromRoute]);

  const getBlockedReason = useCallback((targetStep: 'identify' | 'confirm' | 'entry' | 'complete') => {
    if (targetStep === 'identify') return null;

    if (targetStep === 'confirm') {
      if (!state.identifyMethod && !state.productData?.name) {
        return 'Primeiro escolha um método e identifique o produto.';
      }
      return null;
    }

    if (targetStep === 'entry' && !state.createdProduct) {
      return 'Conclua a etapa Confirmar para criar/selecionar o produto.';
    }

    if (targetStep === 'complete' && !state.linkedEntry) {
      return 'Finalize a vinculação da entrada para liberar o resumo.';
    }

    return null;
  }, [state.identifyMethod, state.productData, state.createdProduct, state.linkedEntry]);

  const confirmExit = () => {
    setShowExitDialog(false);
    wizard.resetWizard();
    goBack();
  };

  const getHeaderTitle = () => {
    switch (state.currentStep) {
      case 'identify':
        return 'Novo Produto';
      case 'confirm':
        return 'Confirmar Dados';
      case 'entry':
        return 'Vincular Estoque';
      case 'complete':
        return 'Concluído';
      default:
        return 'Cadastrar Produto';
    }
  };

  const getHeaderSubtitle = () => {
    switch (state.currentStep) {
      case 'identify':
        return 'Escolha como identificar o produto';
      case 'confirm':
        return 'Revise as informações';
      case 'entry':
        return 'Adicione ao estoque';
      case 'complete':
        return 'Cadastro finalizado com sucesso';
      default:
        return '';
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={brandingColors.primary} />

      {/* Header */}
      <View style={styles.headerContainer}>
        <LinearGradient
          colors={[brandingColors.primary, brandingColors.secondary]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerGradient}
        >
          <View style={styles.headerTop}>
            {state.currentStep !== 'complete' && (
              <TouchableOpacity
                onPress={handleBack}
                style={styles.backButton}
              >
                <Ionicons name="arrow-back" size={24} color={Colors.light.white} />
              </TouchableOpacity>
            )}

            <Text style={styles.headerTitle}>{getHeaderTitle()}</Text>

            {state.currentStep !== 'complete' && <HelpIconButton onColor keepSpace />}
          </View>

          <Text style={styles.headerSubtitle}>{getHeaderSubtitle()}</Text>
        </LinearGradient>
      </View>

      {/* notebook: passos e conteúdo numa coluna central (no celular é só uma View com flex 1) */}
      <View style={[{ flex: 1 }, desktopColumn]}>

      {/* Stepper */}
      {state.currentStep !== 'complete' && (
        <WizardStepper
          currentStep={state.currentStep}
          onStepPress={handleStepPress as any}
          getBlockedReason={getBlockedReason as any}
        />
      )}

      {/* Content - cada step gerencia seu próprio KeyboardAvoidingView */}
      <Animated.View
        style={[
          styles.content,
          {
            opacity: contentOpacity,
            transform: [{ translateY: contentTranslateY }],
          },
        ]}
      >
        {state.currentStep === 'identify' && (
          <WizardStep1
            wizard={wizard}
            categories={categories}
            onNext={() => wizard.goToStep('confirm')}
          />
        )}

        {state.currentStep === 'confirm' && (
          <WizardStep2
            wizard={wizard}
            categories={categories}
            onBack={() => wizard.goToStep('identify')}
          />
        )}

        {state.currentStep === 'entry' && (
          <WizardStep3 wizard={wizard} />
        )}

        {state.currentStep === 'complete' && (
          <WizardComplete wizard={wizard} onGoToProducts={() => router.replace('/(tabs)/products')} />
        )}
      </Animated.View>

      {/* Exit Dialog */}
      <ConfirmDialog
        visible={showExitDialog}
        title="Descartar alterações?"
        message="Você tem dados não salvos. Deseja realmente sair?"
        type="warning"
        confirmText="Descartar"
        cancelText="Continuar"
        onConfirm={confirmExit}
        onCancel={() => setShowExitDialog(false)}
        icon="alert-circle"
      />

      {/* Skip Entry Dialog — confirmar cancelamento de vinculação */}
      <ConfirmDialog
        visible={showSkipEntryDialog}
        title="Cancelar vinculação?"
        message="O produto ficará sem estoque vinculado. Você poderá vincular a uma entrada de estoque mais tarde."
        type="warning"
        confirmText="Sim, cancelar"
        cancelText="Não, continuar"
        onConfirm={() => {
          setShowSkipEntryDialog(false);
          wizard.skipEntry();
        }}
        onCancel={() => setShowSkipEntryDialog(false)}
        icon="close-circle"
      />

      {/* Wizard Dialog — substitui Alert.alert do hook (erros, permissões, etc.) */}
      {state.wizardDialog && (
        <ConfirmDialog
          visible={state.wizardDialog.visible}
          title={state.wizardDialog.title}
          message={state.wizardDialog.message}
          type={state.wizardDialog.type ?? 'warning'}
          confirmText={state.wizardDialog.confirmText ?? 'OK'}
          cancelText={state.wizardDialog.cancelText ?? ''}
          onConfirm={() => {
            state.wizardDialog?.onConfirm?.();
            wizard.clearWizardDialog();
          }}
          onCancel={wizard.clearWizardDialog}
        />
      )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.light.backgroundSecondary,
  },
  headerContainer: {
    marginBottom: 0,
  },
  headerGradient: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.xl + 32,
    paddingBottom: theme.spacing.md,
    borderBottomLeftRadius: theme.borderRadius.xl,
    borderBottomRightRadius: theme.borderRadius.xl,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: theme.spacing.xs,
  },
  backButton: {
    width: 40,
    minHeight: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: theme.fontSize.xl,
    fontWeight: 'bold',
    color: Colors.light.white,
  },
  headerPlaceholder: {
    width: 40,
  },
  headerSubtitle: {
    fontSize: theme.fontSize.md,
    color: Colors.light.white,
    opacity: 0.9,
    textAlign: 'center',
  },
  content: {
    flex: 1,
    backgroundColor: Colors.light.white,
  },
});
