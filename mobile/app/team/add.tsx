/**
 * Add Team Member Screen
 * Formulário para adicionar novo membro à equipe
 */

import { useState, useMemo } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
} from 'react-native';
import { Text, TextInput, Button, Card, HelperText } from 'react-native-paper';
import { ChoiceChip } from '@/components/expenses/FormParts';
import { useRouter } from 'expo-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Colors, theme } from '@/constants/Colors';
import { createTeamMember, getRoleLabel } from '@/services/teamService';
import { UserRole, type TeamMemberCreate } from '@/types';
import { phoneMask } from '@/utils/masks';
import { capitalizeWords } from '@/utils/format';
import ConfirmDialog from '@/components/ui/ConfirmDialog';
import { useBrandingColors } from '@/store/brandingStore';
import { checkEmailAvailability } from '@/services/authService';
import { useDesktopContentStyle } from '@/hooks/useLayout';
import FormGrid from '@/components/layout/FormGrid';
import { goBackOr } from '@/utils/navBack';
import { parseApiError } from '@/utils/apiError';
import { errorStatus } from '@/utils/friendlyError';

export default function AddTeamMemberScreen() {
  const desktopContent = useDesktopContentStyle();
  const brandingColors = useBrandingColors();
  const styles = useMemo(() => createStyles(brandingColors.primary), [brandingColors.primary]);
  const router = useRouter();
  const queryClient = useQueryClient();

  const [formData, setFormData] = useState<TeamMemberCreate>({
    full_name: '',
    email: '',
    phone: '',
    password: '',
    role: UserRole.SELLER,
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showSuccessDialog, setShowSuccessDialog] = useState(false);
  const [showErrorDialog, setShowErrorDialog] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  // Mutation: Criar membro
  const createMutation = useMutation({
    mutationFn: createTeamMember,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team-members'] });
      setShowSuccessDialog(true);
    },
    onError: (error: any) => {
      const detail: string = parseApiError(error);
      if (errorStatus(error) === 400 && /e-?mail/i.test(detail)) {
        setEmailError(detail);  // erro no próprio campo, sem pop-up
        return;
      }
      setErrorMessage(detail || 'Erro ao criar membro da equipe');
      setShowErrorDialog(true);
    },
  });

  // E-mail já usado: avisa na hora (ao sair do campo) e também se o servidor recusar ao salvar
  const [emailError, setEmailError] = useState('');
  const checkEmailFree = async () => {
    const email = formData.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    try {
      const r = await checkEmailAvailability(email);
      if (!r.available) setEmailError('Este e-mail já está cadastrado (nesta loja ou em outra). Use outro e-mail para este membro.');
    } catch {
      // sem rede ou serviço fora: o servidor confere de novo ao salvar
    }
  };

  // Validar e submeter
  const handleSubmit = () => {
    if (emailError) return;
    // Validações
    if (!formData.full_name.trim()) {
      setErrorMessage('Informe o nome completo');
      setShowErrorDialog(true);
      return;
    }
    if (!formData.email.trim()) {
      setErrorMessage('Informe o email');
      setShowErrorDialog(true);
      return;
    }
    // Validação de email mais rigorosa
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(formData.email)) {
      setErrorMessage('Email inválido. Use o formato: exemplo@dominio.com');
      setShowErrorDialog(true);
      return;
    }
    if (formData.phone && formData.phone.replace(/\D/g, '').length < 10) {
      setErrorMessage('Telefone inválido. Use o formato: (00) 00000-0000');
      setShowErrorDialog(true);
      return;
    }
    if (!formData.password || formData.password.length < 6) {
      setErrorMessage('A senha deve ter pelo menos 6 caracteres');
      setShowErrorDialog(true);
      return;
    }
    if (formData.password !== confirmPassword) {
      setErrorMessage('As senhas não conferem');
      setShowErrorDialog(true);
      return;
    }

    // Remove máscara do telefone antes de enviar
    const dataToSend = {
      ...formData,
      phone: formData.phone ? formData.phone.replace(/\D/g, '') : '',
    };

    createMutation.mutate(dataToSend);
  };

  const roleOptions = [
    { value: UserRole.SELLER, label: 'Vendedor' },
    { value: UserRole.CASHIER, label: 'Caixa' },
    { value: UserRole.MANAGER, label: 'Gerente' },
    { value: UserRole.ADMIN, label: 'Admin' },
  ];

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={brandingColors.primary} />
      {/* Header com gradiente */}
      <View style={styles.headerContainer}>
        <LinearGradient
          colors={[brandingColors.primary, brandingColors.secondary]}
          style={styles.headerGradient}
        >
          <View style={styles.headerContent}>
            <View style={styles.headerTop}>
              <TouchableOpacity
                onPress={() => goBackOr(router, '/team')}
                style={styles.backButton}
              >
                <Ionicons name="arrow-back" size={24} color={Colors.light.white} />
              </TouchableOpacity>

              <Text style={styles.headerTitle}>
                Novo Membro
              </Text>

              <View style={styles.headerPlaceholder} />
            </View>

            <View style={styles.headerInfo}>
              <Text style={styles.headerSubtitle}>
                Adicione um colaborador à sua equipe
              </Text>
            </View>
          </View>
        </LinearGradient>
      </View>

      <KeyboardAvoidingView
        style={styles.content}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          style={styles.scrollView}
          contentContainerStyle={[styles.scrollContent, desktopContent]}
          keyboardShouldPersistTaps="handled"
        >
        <FormGrid>
{/* Card: Informações Pessoais */}
        <Card style={styles.card}>
          <Card.Content>
            <View style={styles.cardHeader}>
              <View style={[styles.cardHeaderIcon, { backgroundColor: brandingColors.primary + '15' }]}>
                <Ionicons name="person-outline" size={20} color={brandingColors.primary} />
              </View>
              <Text style={styles.cardTitle}>Informações Pessoais</Text>
            </View>

          <TextInput
            label="Nome Completo *"
            value={formData.full_name}
            onChangeText={(text) => {
              // Capitaliza primeira letra de cada palavra
              const capitalized = capitalizeWords(text);
              setFormData({ ...formData, full_name: capitalized });
            }}
            style={styles.input}
            mode="outlined"
            left={<TextInput.Icon icon="account" />}
            autoCapitalize="words"
          />

          <TextInput
            label="Email *"
            value={formData.email}
            onChangeText={(text) => {
              setFormData({ ...formData, email: text.toLowerCase() });
              if (emailError) setEmailError('');
            }}
            onBlur={checkEmailFree}
            style={styles.input}
            mode="outlined"
            keyboardType="email-address"
            autoCapitalize="none"
            error={!!emailError}
            left={<TextInput.Icon icon="email" />}
            placeholder="exemplo@dominio.com"
          />
          {!!emailError && <HelperText type="error" visible>{emailError}</HelperText>}

          <TextInput
            label="Telefone"
            value={formData.phone}
            onChangeText={(text) => {
              // Aplica máscara de telefone
              const masked = phoneMask(text);
              setFormData({ ...formData, phone: masked });
            }}
            style={styles.input}
            mode="outlined"
            keyboardType="phone-pad"
            left={<TextInput.Icon icon="phone" />}
            placeholder="(00) 00000-0000"
          />
          </Card.Content>
        </Card>

        {/* Card: Função */}
        <Card style={styles.card}>
          <Card.Content>
            <View style={styles.cardHeader}>
              <View style={[styles.cardHeaderIcon, { backgroundColor: brandingColors.primary + '15' }]}>
                <Ionicons name="briefcase-outline" size={20} color={brandingColors.primary} />
              </View>
              <Text style={styles.cardTitle}>Função na Loja</Text>
            </View>

          {/* 4 funções em 2 linhas: lado a lado as palavras ficavam cortadas ("Vend...", "Gere...") */}
          <View style={styles.roleGrid}>
            {roleOptions.map((o) => (
              <View key={o.value} style={styles.roleCell}>
                <ChoiceChip label={o.label} selected={formData.role === o.value}
                  onPress={() => setFormData({ ...formData, role: o.value as UserRole })} />
              </View>
            ))}
          </View>

          <View style={styles.roleDescription}>
            <Ionicons name="information-circle" size={18} color={Colors.light.textSecondary} />
            <Text style={styles.roleDescriptionText}>
              {formData.role === UserRole.ADMIN && 'Acesso total: gerenciar equipe, produtos, vendas e configurações.'}
              {formData.role === UserRole.MANAGER && 'Pode gerenciar produtos, vendas e ver relatórios.'}
              {formData.role === UserRole.SELLER && 'Pode realizar vendas e visualizar produtos.'}
              {formData.role === UserRole.CASHIER && 'Acesso apenas ao PDV para registrar vendas.'}
            </Text>
          </View>
          </Card.Content>
        </Card>

        {/* Card: Senha */}
        <Card style={styles.card}>
          <Card.Content>
            <View style={styles.cardHeader}>
              <View style={[styles.cardHeaderIcon, { backgroundColor: brandingColors.primary + '15' }]}>
                <Ionicons name="lock-closed-outline" size={20} color={brandingColors.primary} />
              </View>
              <Text style={styles.cardTitle}>Senha de Acesso</Text>
            </View>

          <TextInput
            label="Senha *"
            value={formData.password}
            onChangeText={(text) => setFormData({ ...formData, password: text })}
            style={styles.input}
            mode="outlined"
            secureTextEntry={!showPassword}
            left={<TextInput.Icon icon="lock" />}
            right={
              <TextInput.Icon
                icon={showPassword ? 'eye-off' : 'eye'}
                onPress={() => setShowPassword(!showPassword)}
              />
            }
          />

          <TextInput
            label="Confirmar Senha *"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            style={styles.input}
            mode="outlined"
            secureTextEntry={!showPassword}
            left={<TextInput.Icon icon="lock-check" />}
          />

          <Text style={styles.passwordHint}>
            A senha deve ter pelo menos 6 caracteres
          </Text>
          </Card.Content>
        </Card>

</FormGrid>

        {/* Botões de ação */}
        <View style={styles.actions}>
          <Button
            mode="outlined"
            onPress={() => goBackOr(router, '/team')}
            style={styles.button}
            disabled={createMutation.isPending}
          >
            Cancelar
          </Button>
          <Button
            mode="contained"
            onPress={handleSubmit}
            style={[styles.button, styles.buttonPrimary, { backgroundColor: brandingColors.primary }]}
            loading={createMutation.isPending}
            disabled={createMutation.isPending}
            icon="account-plus"
          >
            Adicionar à Equipe
          </Button>
        </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Dialog de Sucesso */}
      <ConfirmDialog
        visible={showSuccessDialog}
        title="Sucesso!"
        message="Membro adicionado à equipe com sucesso!"
        confirmText="OK"
        onConfirm={() => {
          setShowSuccessDialog(false);
          router.back();
        }}
        onCancel={() => {
          setShowSuccessDialog(false);
          router.back();
        }}
        type="success"
        icon="checkmark-circle"
      />

      {/* Dialog de Erro */}
      <ConfirmDialog
        visible={showErrorDialog}
        title="Erro"
        message={errorMessage}
        confirmText="OK"
        onConfirm={() => setShowErrorDialog(false)}
        onCancel={() => setShowErrorDialog(false)}
        type="danger"
        icon="alert-circle"
      />
    </View>
  );
}

const createStyles = (brand: string) => StyleSheet.create({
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
    paddingBottom: theme.spacing.sm,
    borderBottomLeftRadius: theme.borderRadius.xl,
    borderBottomRightRadius: theme.borderRadius.xl,
  },
  headerContent: {
    marginTop: 0,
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
    color: Colors.light.white,
    fontWeight: 'bold' as const,
    textAlign: 'center',
    flex: 1,
    fontSize: theme.fontSize.xl,
  },
  headerPlaceholder: {
    width: 40,
  },
  headerInfo: {
    alignItems: 'center',
    paddingHorizontal: theme.spacing.sm,
    maxWidth: '90%',
    alignSelf: 'center',
  },
  headerSubtitle: {
    color: Colors.light.white,
    fontSize: theme.fontSize.sm,
    opacity: 0.9,
    textAlign: 'center',
  },
  content: {
    flex: 1,
    backgroundColor: Colors.light.white,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    padding: theme.spacing.md,
    paddingBottom: theme.spacing.xl,
  },
  card: {
    marginBottom: 16,
    borderRadius: 16,
    elevation: 2,
    backgroundColor: Colors.light.background,
    borderWidth: 1,
    borderColor: Colors.light.border,
    shadowColor: Colors.light.black,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: Colors.light.border,
  },
  cardHeaderIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    backgroundColor: brand + '15',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 12,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: Colors.light.text,
  },
  input: {
    marginBottom: theme.spacing.sm,
    backgroundColor: Colors.light.background,
  },
  roleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  roleCell: { minWidth: '45%', flexGrow: 1 },
  segmented: {
    marginBottom: 12,
  },
  roleDescription: {
    flexDirection: 'row',
    backgroundColor: Colors.light.surfaceMuted,
    padding: 12,
    borderRadius: 12,
    gap: 8,
    alignItems: 'flex-start',
  },
  roleDescriptionText: {
    flex: 1,
    fontSize: 13,
    color: Colors.light.textSecondary,
    lineHeight: 18,
  },
  passwordHint: {
    fontSize: 12,
    color: Colors.light.textTertiary,
    marginTop: -4,
    marginBottom: 0,
  },
  actions: {
    flexDirection: 'row',
    gap: theme.spacing.sm,
    marginTop: theme.spacing.lg,
  },
  button: {
    flex: 1,
  },
  buttonPrimary: {
    backgroundColor: brand,
  },
});
