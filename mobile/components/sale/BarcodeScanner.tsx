/**
 * Scanner de código de barras para PDV
 *
 * Utiliza expo-camera (CameraView) para ler códigos de barras
 * e buscar produtos automaticamente
 */

import { useState, useRef, useEffect } from 'react';
import { View, StyleSheet, Linking, Alert } from 'react-native';
import { Modal, Portal, Text } from 'react-native-paper';
import AppButton from '@/components/ui/AppButton';
import { CameraView, useCameraPermissions, BarcodeScanningResult } from 'expo-camera';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors } from '@/constants/Colors';
import { haptics } from '@/utils/haptics';
import { getProductByBarcode } from '@/services/productService';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import type { Product } from '@/types';
import { ActivityIndicator } from '@/components/ui/MagnifierLoader';
import { useBrandingColors } from '@/store/brandingStore';
import ScreenLoader from '@/components/ui/ScreenLoader';
import { errorStatus } from '@/utils/friendlyError';

interface BarcodeScannerProps {
  visible: boolean;
  onDismiss: () => void;
  onProductFound: (product: Product) => void;
}

export default function BarcodeScanner({
  visible,
  onDismiss,
  onProductFound,
}: BarcodeScannerProps) {
  const brandingColors = useBrandingColors();
  const [permission, requestPermission] = useCameraPermissions();
  const [isScanning, setIsScanning] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [blockedDialogVisible, setBlockedDialogVisible] = useState(false);
  const lastScannedRef = useRef<string | null>(null);

  /**
   * Reset estado ao abrir/fechar
   */
  const handleModalShow = () => {
    setIsScanning(true);
    setIsLoading(false);
    lastScannedRef.current = null;
  };

  useEffect(() => {
    if (visible) handleModalShow();
  }, [visible]);

  /**
   * Handler para quando um código é escaneado
   */
  const handleBarcodeScanned = async (result: BarcodeScanningResult) => {
    const { data } = result;

    // Prevenir múltiplos scans simultâneos do mesmo código
    if (!isScanning || isLoading || lastScannedRef.current === data) {
      return;
    }

    lastScannedRef.current = data;
    setIsScanning(false);
    setIsLoading(true);
    haptics.medium();

    try {
      // Buscar produto por código de barras
      const product = await getProductByBarcode(data);

      // Sucesso - adicionar ao carrinho
      haptics.success();
      onProductFound(product);
      onDismiss();
    } catch (error: any) {
      haptics.error();

      // Exibir erro específico
      const errorMessage =
        errorStatus(error) === 404
          ? `Produto não encontrado para o código de barras: ${data}`
          : 'Erro ao buscar produto. Verifique sua conexão e tente novamente.';

      Alert.alert('Produto não encontrado', errorMessage, [
        {
          text: 'Escanear novamente',
          onPress: () => {
            setIsScanning(true);
            setIsLoading(false);
            lastScannedRef.current = null;
          },
        },
        {
          text: 'Fechar',
          style: 'cancel',
          onPress: onDismiss,
        },
      ]);
    }
  };

  /**
   * Renderizar conteúdo baseado no estado de permissão
   */
  const renderContent = () => {
    // Permissão não verificada ainda
    if (!permission) {
      return (
        <View style={styles.centerContent}>
          <ScreenLoader inline />
          <Text style={styles.statusText}>Verificando permissão da câmera...</Text>
        </View>
      );
    }

    // Permissão negada
    if (!permission.granted) {
      const bloqueada = !permission.canAskAgain;
      return (
        <View style={styles.centerContent}>
          <Ionicons name="camera-outline" size={64} color={Colors.light.textSecondary} />
          <Text variant="titleMedium" style={styles.errorTitle}>
            Câmera não disponível
          </Text>
          <Text style={styles.errorDescription}>
            {bloqueada
              ? 'O acesso à câmera foi bloqueado. Habilite nas configurações do celular.'
              : 'Permita o acesso à câmera para usar o scanner de código de barras.'}
          </Text>
          <AppButton
            label={bloqueada ? 'Abrir Configurações' : 'Permitir Câmera'}
            icon="camera-outline"
            onPress={bloqueada ? () => setBlockedDialogVisible(true) : requestPermission}
            fullWidth
            style={styles.button}
          />
          <AppButton
            label="Fechar"
            variant="outlined"
            onPress={onDismiss}
            fullWidth
            style={{ ...styles.button, marginTop: 12 }}
          />
        </View>
      );
    }

    // Scanner ativo
    return (
      <View style={styles.scannerContainer}>
        <CameraView
          style={StyleSheet.absoluteFillObject}
          facing="back"
          barcodeScannerSettings={{
            barcodeTypes: [
              'ean13',
              'ean8',
              'upc_a',
              'upc_e',
              'code39',
              'code128',
              'qr',
            ],
          }}
          onBarcodeScanned={isScanning ? handleBarcodeScanned : undefined}
        />

        {/* Overlay com guia de escaneamento */}
        <View style={styles.overlay}>
          <View style={styles.topOverlay} />

          <View style={styles.middleRow}>
            <View style={styles.sideOverlay} />

            {/* Área de foco */}
            <View style={styles.focusBox}>
              <View style={[styles.corner, styles.cornerTopLeft]} />
              <View style={[styles.corner, styles.cornerTopRight]} />
              <View style={[styles.corner, styles.cornerBottomLeft]} />
              <View style={[styles.corner, styles.cornerBottomRight]} />
            </View>

            <View style={styles.sideOverlay} />
          </View>

          <View style={styles.bottomOverlay}>
            <Text style={styles.instructionText}>
              {isLoading ? 'Buscando produto...' : 'Posicione o código de barras na área marcada'}
            </Text>

            {isLoading && (
              <ActivityIndicator
                size="large"
                color={Colors.light.white}
                style={styles.loader}
              />
            )}

            <AppButton
              label="Cancelar"
              icon="close"
              onPress={onDismiss}
              backgroundColor="rgba(255, 255, 255, 0.2)"
              textColor={Colors.light.white}
              style={styles.cancelButton}
            />
          </View>
        </View>
      </View>
    );
  };

  return (
    <Portal>
      <Modal
        visible={visible}
        onDismiss={onDismiss}
        contentContainerStyle={styles.modal}
      >
        {renderContent()}
      </Modal>

      <ConfirmDialog
        visible={blockedDialogVisible}
        type="warning"
        icon="camera"
        title="Câmera bloqueada"
        message="O acesso à câmera foi negado. Para escanear códigos de barras, abra as Configurações do celular e permita o acesso."
        confirmText="Abrir Configurações"
        cancelText="Agora não"
        onConfirm={() => { setBlockedDialogVisible(false); Linking.openSettings(); }}
        onCancel={() => setBlockedDialogVisible(false)}
      />
    </Portal>
  );
}

const styles = StyleSheet.create({
  modal: {
    flex: 1,
    backgroundColor: Colors.light.background,
  },
  scannerContainer: {
    flex: 1,
    position: 'relative',
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'transparent',
  },
  topOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  middleRow: {
    flexDirection: 'row',
    height: 250, // altura-fixa-ok: moldura da câmera tem tamanho fixo
  },
  sideOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  focusBox: {
    width: 300,
    height: 250, // altura-fixa-ok: moldura da câmera tem tamanho fixo
    position: 'relative',
  },
  corner: {
    position: 'absolute',
    width: 40,
    height: 40, // altura-fixa-ok: canto da moldura da câmera
    borderColor: Colors.light.white,
  },
  cornerTopLeft: {
    top: 0,
    left: 0,
    borderTopWidth: 4,
    borderLeftWidth: 4,
  },
  cornerTopRight: {
    top: 0,
    right: 0,
    borderTopWidth: 4,
    borderRightWidth: 4,
  },
  cornerBottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: 4,
    borderLeftWidth: 4,
  },
  cornerBottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: 4,
    borderRightWidth: 4,
  },
  bottomOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingBottom: 40,
  },
  instructionText: {
    color: Colors.light.white,
    fontSize: 16,
    textAlign: 'center',
    marginBottom: 20,
    fontWeight: '500',
  },
  loader: {
    marginBottom: 20,
  },
  cancelButton: {
    marginTop: 20,
    minWidth: 200,
  },
  centerContent: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: Colors.light.background,
  },
  statusText: {
    marginTop: 16,
    color: Colors.light.textSecondary,
  },
  errorTitle: {
    marginTop: 16,
    marginBottom: 8,
    fontWeight: '600',
    textAlign: 'center',
  },
  errorDescription: {
    marginBottom: 24,
    color: Colors.light.textSecondary,
    textAlign: 'center',
    lineHeight: 20,
  },
  button: {
    minWidth: 200,
  },
});
