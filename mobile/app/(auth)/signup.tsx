import React, { useRef, useState } from 'react';
import {
  View,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  TouchableOpacity,
  useWindowDimensions,
} from 'react-native';
import { Text, TextInput } from 'react-native-paper';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import Ionicons from '@expo/vector-icons/Ionicons';
import AppButton from '@/components/ui/AppButton';
import AuthSteps from '@/components/auth/AuthSteps';
import { ProvadorLogo } from '@/components/branding/ProvadorLogo';
import { BRAND, BRAND_GRADIENT } from '@/constants/Brand';
import { Colors, theme } from '@/constants/Colors';
import { useSignupDraftStore } from '@/store/signupDraftStore';
import {
  fieldError,
  formatPhone,
  passwordChecks,
  validateSignup,
  type SignupField,
  type SignupForm,
} from '@/utils/signupValidation';

/** A partir daqui a tela vira duas colunas (promessa à esquerda, formulário à direita). */
const WIDE_BREAKPOINT = 900;

const BENEFITS = [
  'Sem cartão de crédito para começar',
  'Estoque, vendas, crediário e lucro do mês',
  'No celular e no computador, sem instalar nada',
];

/**
 * Linha de aviso embaixo do campo. A altura é sempre reservada: a mensagem aparece sem empurrar o botão
 * (antes, o erro que surgia ao sair do campo mexia o botão no meio do clique e o primeiro toque se perdia).
 */
function FieldNote({ error, hint }: { error?: string; hint?: string }) {
  return (
    <View style={styles.note}>
      {error ? (
        <Text style={styles.noteError} accessibilityRole="alert">
          {error}
        </Text>
      ) : hint ? (
        <Text style={styles.noteHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

/** Largura mínima da lista de exigências para caber 2 colunas com o texto inteiro em uma linha (medido em 13 px). */
const RULES_TWO_COLUMNS_MIN = 316;

export default function SignupScreen() {
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_BREAKPOINT;

  const [form, setForm] = useState<SignupForm>({ fullName: '', email: '', password: '', phone: '' });
  const [touched, setTouched] = useState<Partial<Record<SignupField, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // Largura real da lista de exigências: 2 colunas só quando cabe o texto inteiro, senão 1 coluna (nunca quebra torto).
  const [rulesWidth, setRulesWidth] = useState(0);
  const rulesInTwoColumns = rulesWidth === 0 || rulesWidth >= RULES_TWO_COLUMNS_MIN;

  const nameRef = useRef<any>(null);
  const emailRef = useRef<any>(null);
  const passwordRef = useRef<any>(null);
  const phoneRef = useRef<any>(null);
  const refs: Record<SignupField, React.MutableRefObject<any>> = {
    fullName: nameRef,
    email: emailRef,
    password: passwordRef,
    phone: phoneRef,
  };

  const setField = (field: SignupField, value: string) => setForm((f) => ({ ...f, [field]: value }));
  const markTouched = (field: SignupField) => setTouched((t) => (t[field] ? t : { ...t, [field]: true }));

  // Erro só aparece depois que a pessoa saiu do campo (ou tentou continuar); daí em diante acompanha o que ela digita.
  const errorOf = (field: SignupField): string => (touched[field] || submitted ? fieldError(field, form) : '');

  const passwordShowsRules = !!touched.password || submitted;
  const checks = passwordChecks(form.password);

  const handleContinue = () => {
    setSubmitted(true);
    const errors = validateSignup(form);
    const firstInvalid = (['fullName', 'email', 'password', 'phone'] as SignupField[]).find((f) => errors[f]);
    if (firstInvalid) {
      refs[firstInvalid].current?.focus?.();
      return;
    }
    useSignupDraftStore.getState().setDraft({
      full_name: form.fullName.trim(),
      email: form.email.trim().toLowerCase(),
      password: form.password,
      phone: form.phone.trim() || undefined,
    });
    router.push('/(auth)/create-store');
  };

  const pitch = (
    <View style={wide ? styles.pitchWide : styles.pitch}>
      <View style={styles.brandRow}>
        <ProvadorLogo size={wide ? 48 : 40} variant="icon" />
        <Text style={styles.brandName}>{BRAND.name}</Text>
      </View>
      <Text style={[styles.title, wide && styles.titleWide]}>{'Comece seus 30\u00A0dias\u00A0grátis'}</Text>
      {wide ? (
        <>
          <Text style={[styles.subtitle, styles.subtitleWide]}>
            Cadastre a sua loja e acompanhe estoque, vendas e o lucro do mês no mesmo lugar.
          </Text>
          <View style={styles.benefits}>
            {BENEFITS.map((b) => (
              <View key={b} style={styles.benefit}>
                <Ionicons name="checkmark-circle" size={22} color={Colors.light.white} />
                <Text style={styles.benefitText}>{b}</Text>
              </View>
            ))}
          </View>
        </>
      ) : (
        <Text style={styles.subtitle}>Sem cartão. São só dois passos.</Text>
      )}
    </View>
  );

  const card = (
    <View style={[styles.card, wide && styles.cardWide]}>
      <AuthSteps current={1} />
      <Text style={styles.cardTitle}>Crie o seu acesso</Text>

      <View style={styles.form}>
        <TextInput
          ref={nameRef}
          label="Nome completo"
          value={form.fullName}
          onChangeText={(t) => setField('fullName', t)}
          onBlur={() => markTouched('fullName')}
          onSubmitEditing={() => emailRef.current?.focus?.()}
          mode="outlined"
          error={!!errorOf('fullName')}
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
          returnKeyType="next"
          left={<TextInput.Icon icon="account" />}
          style={styles.input}
          outlineColor={Colors.light.border}
          activeOutlineColor={Colors.light.primary}
        />
        <FieldNote error={errorOf('fullName')} hint="Nome e sobrenome." />

        <TextInput
          ref={emailRef}
          label="E-mail"
          value={form.email}
          onChangeText={(t) => setField('email', t)}
          onBlur={() => markTouched('email')}
          onSubmitEditing={() => passwordRef.current?.focus?.()}
          mode="outlined"
          error={!!errorOf('email')}
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          textContentType="emailAddress"
          returnKeyType="next"
          left={<TextInput.Icon icon="email" />}
          style={styles.input}
          outlineColor={Colors.light.border}
          activeOutlineColor={Colors.light.primary}
        />
        <FieldNote error={errorOf('email')} hint="É com ele que você entra no Provador." />

        <TextInput
          ref={passwordRef}
          label="Senha"
          value={form.password}
          onChangeText={(t) => setField('password', t)}
          onBlur={() => markTouched('password')}
          onSubmitEditing={() => phoneRef.current?.focus?.()}
          mode="outlined"
          error={passwordShowsRules && !!errorOf('password')}
          secureTextEntry={!showPassword}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="new-password"
          textContentType="newPassword"
          returnKeyType="next"
          left={<TextInput.Icon icon="lock" />}
          right={
            <TextInput.Icon
              icon={showPassword ? 'eye-off' : 'eye'}
              onPress={() => setShowPassword((s) => !s)}
              accessibilityLabel={showPassword ? 'Esconder a senha' : 'Mostrar a senha'}
            />
          }
          style={styles.input}
          outlineColor={Colors.light.border}
          activeOutlineColor={Colors.light.primary}
        />
        <View
          style={styles.rules}
          accessibilityLabel="Exigências da senha"
          onLayout={(e) => setRulesWidth(Math.round(e.nativeEvent.layout.width))}
        >
          {checks.map((c) => {
            const missing = !c.ok && passwordShowsRules;
            return (
              <View key={c.id} style={[styles.rule, rulesInTwoColumns ? styles.ruleHalf : styles.ruleFull]}>
                <Ionicons
                  name={c.ok ? 'checkmark-circle' : missing ? 'close-circle' : 'ellipse-outline'}
                  size={16}
                  color={c.ok ? Colors.light.success : missing ? Colors.light.error : Colors.light.textTertiary}
                />
                <Text style={[styles.ruleText, c.ok && styles.ruleTextOk, missing && styles.ruleTextMissing]}>
                  {c.label}
                </Text>
              </View>
            );
          })}
        </View>

        <TextInput
          ref={phoneRef}
          label="Celular (opcional)"
          value={form.phone}
          onChangeText={(t) => setField('phone', formatPhone(t))}
          onBlur={() => markTouched('phone')}
          onSubmitEditing={handleContinue}
          mode="outlined"
          error={!!errorOf('phone')}
          keyboardType="phone-pad"
          autoComplete="tel"
          textContentType="telephoneNumber"
          returnKeyType="done"
          maxLength={15}
          left={<TextInput.Icon icon="phone" />}
          style={styles.input}
          outlineColor={Colors.light.border}
          activeOutlineColor={Colors.light.primary}
        />
        <FieldNote error={errorOf('phone')} hint="Com DDD." />

        <AppButton
          variant="primary"
          size="lg"
          fullWidth
          icon="arrow-forward-circle-outline"
          label="Continuar"
          onPress={handleContinue}
          style={styles.primaryButton}
        />
        <Text style={styles.nextHint}>Próximo passo: nome e endereço da sua loja.</Text>
      </View>

      <View style={styles.loginRow}>
        <Text style={styles.loginLabel}>Já tem uma conta?</Text>
        <TouchableOpacity onPress={() => router.replace('/(auth)/login')} style={styles.loginLink} activeOpacity={0.8}>
          <Text style={styles.loginLinkText}>Entrar</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  return (
    <LinearGradient colors={BRAND_GRADIENT} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.gradient}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <KeyboardAvoidingView style={styles.keyboardView} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView
            contentContainerStyle={styles.scroll}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={wide ? styles.shellWide : styles.shell}>
              {pitch}
              {card}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  gradient: { flex: 1 },
  safe: { flex: 1, backgroundColor: 'transparent' },
  keyboardView: { flex: 1 },
  scroll: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingVertical: theme.spacing.lg,
  },
  shell: {
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    paddingHorizontal: theme.spacing.md,
    gap: theme.spacing.lg,
  },
  shellWide: {
    width: '100%',
    maxWidth: 1040,
    alignSelf: 'center',
    paddingHorizontal: theme.spacing.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 56,
  },

  // Promessa (esquerda no computador, topo no celular)
  pitch: { alignItems: 'center', gap: theme.spacing.sm },
  pitchWide: { flex: 1, maxWidth: 440, gap: 18 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  brandName: { color: Colors.light.white, fontSize: 22, fontWeight: '700', letterSpacing: -0.4 },
  title: {
    color: Colors.light.white,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.6,
    lineHeight: 34,
    textAlign: 'center',
  },
  titleWide: { fontSize: 42, lineHeight: 48, letterSpacing: -1, textAlign: 'left' },
  subtitle: { color: 'rgba(255,255,255,0.92)', fontSize: theme.fontSize.base, textAlign: 'center' },
  subtitleWide: { fontSize: 18, lineHeight: 26, textAlign: 'left' },
  benefits: { gap: 12, marginTop: 6 },
  benefit: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  benefitText: { color: Colors.light.white, fontSize: theme.fontSize.base, fontWeight: '600', flexShrink: 1 },

  // Cartão do formulário
  card: {
    width: '100%',
    backgroundColor: Colors.light.white,
    borderRadius: theme.borderRadius.xxl,
    padding: theme.spacing.lg,
    elevation: 4,
    shadowColor: Colors.light.black,
    shadowOpacity: 0.14,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
  },
  cardWide: { width: 460, flexShrink: 0, padding: theme.spacing.xl },
  cardTitle: { fontSize: 22, fontWeight: '700', color: Colors.light.text, marginBottom: theme.spacing.md },
  form: { gap: 0 },
  input: { backgroundColor: Colors.light.white },
  note: { minHeight: 22, paddingHorizontal: 4, paddingTop: 3, justifyContent: 'flex-start' },
  noteError: { color: Colors.light.errorDark, fontSize: 13, fontWeight: '600', lineHeight: 18 },
  noteHint: { color: Colors.light.textSecondary, fontSize: 13, lineHeight: 18 },

  // Exigências da senha
  rules: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 6, paddingHorizontal: 4, paddingTop: 8, paddingBottom: 12 },
  rule: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  ruleHalf: { width: '50%' },
  ruleFull: { width: '100%' },
  ruleText: { color: Colors.light.textSecondary, fontSize: 13, flexShrink: 1 },
  ruleTextOk: { color: Colors.light.successDark }, // sem negrito: o texto não pode ficar mais largo quando a regra é cumprida
  ruleTextMissing: { color: Colors.light.errorDark },

  primaryButton: { marginTop: theme.spacing.sm },
  nextHint: {
    color: Colors.light.textSecondary,
    fontSize: 13,
    textAlign: 'center',
    marginTop: 10,
  },
  loginRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: theme.spacing.md,
    gap: 2,
  },
  loginLabel: { color: Colors.light.textSecondary, fontSize: theme.fontSize.md },
  loginLink: { paddingVertical: 6, paddingHorizontal: 6, borderRadius: 8 },
  loginLinkText: { color: Colors.light.primary, fontWeight: '700', fontSize: theme.fontSize.md },
});
