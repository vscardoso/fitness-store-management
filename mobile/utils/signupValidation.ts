/**
 * Regras do cadastro (tela `(auth)/signup`), sem imports para rodar nos testes do node
 * (`node scripts/test-signup-validation.mts`). As regras de senha repetem as do servidor
 * (`backend/app/schemas/signup.py`): quem manda é o servidor, a tela só avisa antes de enviar.
 */

export interface SignupForm {
  fullName: string;
  email: string;
  password: string;
  phone: string;
}

export type SignupField = keyof SignupForm;
export type SignupErrors = Partial<Record<SignupField, string>>;

export interface PasswordCheck {
  id: 'length' | 'upper' | 'lower' | 'digit';
  label: string;
  ok: boolean;
}

/** As quatro exigências da senha, na ordem em que a tela as mostra. */
export function passwordChecks(password: string): PasswordCheck[] {
  return [
    { id: 'length', label: '8 ou mais caracteres', ok: password.length >= 8 },
    { id: 'upper', label: 'Uma letra maiúscula', ok: /[A-ZÀ-ÖØ-Þ]/.test(password) },
    { id: 'lower', label: 'Uma letra minúscula', ok: /[a-zß-öø-ÿ]/.test(password) },
    { id: 'digit', label: 'Um número', ok: /[0-9]/.test(password) },
  ];
}

export function nameError(value: string): string {
  const v = value.trim();
  if (!v) return 'Informe o seu nome';
  if (v.length < 3) return 'Use pelo menos 3 letras';
  return '';
}

export function emailError(value: string): string {
  const v = value.trim();
  if (!v) return 'Informe o seu e-mail';
  if (!/^\S+@\S+\.\S+$/.test(v)) return 'Esse e-mail não parece certo. Exemplo: nome@loja.com.br';
  return '';
}

export function passwordError(value: string): string {
  if (!value) return 'Crie uma senha';
  const falta = passwordChecks(value).find((c) => !c.ok);
  if (!falta) return '';
  if (falta.id === 'length') return 'Use 8 ou mais caracteres';
  if (falta.id === 'upper') return 'Falta uma letra maiúscula';
  if (falta.id === 'lower') return 'Falta uma letra minúscula';
  return 'Falta um número';
}

/** Celular é opcional: vazio é válido. Preenchido precisa de DDD + número (10 ou 11 dígitos). */
export function phoneError(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length === 0) return '';
  if (digits.length < 10) return 'Informe com DDD. Exemplo: (34) 99999-0000';
  return '';
}

/** Máscara enquanto digita: fixo (DD) 9999-9999 e celular (DD) 99999-9999 (o 11º dígito reorganiza o hífen). */
export function formatPhone(text: string): string {
  const d = text.replace(/\D/g, '').slice(0, 11);
  if (d.length === 0) return '';
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

export function fieldError(field: SignupField, form: SignupForm): string {
  if (field === 'fullName') return nameError(form.fullName);
  if (field === 'email') return emailError(form.email);
  if (field === 'password') return passwordError(form.password);
  return phoneError(form.phone);
}

/** Só devolve os campos com problema; objeto vazio = pode continuar. */
export function validateSignup(form: SignupForm): SignupErrors {
  const errors: SignupErrors = {};
  (['fullName', 'email', 'password', 'phone'] as SignupField[]).forEach((f) => {
    const msg = fieldError(f, form);
    if (msg) errors[f] = msg;
  });
  return errors;
}
