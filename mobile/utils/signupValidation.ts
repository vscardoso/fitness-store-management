/**
 * Regras do cadastro (tela `(auth)/signup`), sem imports para rodar nos testes do node
 * (`node scripts/test-signup-validation.mts`). As regras de senha repetem as do servidor
 * (`backend/app/schemas/signup.py`) e as de celular e e-mail repetem `backend/app/core/contact_validation.py`:
 * quem manda é o servidor, a tela só avisa antes de enviar. Mexeu aqui, mexa lá (e nos dois testes).
 */

/** DDDs que existem no Brasil (Anatel). */
const DDDS_VALIDOS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19, 21, 22, 24, 27, 28, 31, 32, 33, 34, 35, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55, 61, 62, 63, 64, 65, 66, 67, 68, 69, 71, 73, 74, 75, 77, 79, 81, 82, 83, 84, 85, 86, 87, 88, 89, 91, 92,
  93, 94, 95, 96, 97, 98, 99,
]);

/** Erros de digitação comuns no domínio do e-mail (nenhum deles é um provedor de verdade). */
const DOMINIOS_COM_ERRO: Record<string, string> = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gmil.com': 'gmail.com',
  'gnail.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.co': 'gmail.com',
  'gmail.com.br': 'gmail.com', 'gmail.cm': 'gmail.com', 'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com',
  'hotmail.con': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'outlook.con': 'outlook.com', 'outlok.com': 'outlook.com',
  'yaho.com': 'yahoo.com', 'yahho.com': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'icloud.con': 'icloud.com',
  'iclod.com': 'icloud.com',
};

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
  const ruim = 'Esse e-mail não parece certo';
  if (/\s/.test(v) || (v.match(/@/g) ?? []).length !== 1) return ruim;
  const lower = v.toLowerCase();
  const arroba = lower.lastIndexOf('@');
  const local = lower.slice(0, arroba);
  const dominio = lower.slice(arroba + 1);
  if (!local || !dominio || local.length > 64 || lower.includes('..') || local.startsWith('.') || local.endsWith('.')) return ruim;
  const partes = dominio.split('.');
  const ultima = partes[partes.length - 1];
  if (partes.length < 2 || !/^[a-z]{2,}$/.test(ultima) || partes.some((p) => !p || p.startsWith('-') || p.endsWith('-'))) return ruim;
  const certo = DOMINIOS_COM_ERRO[dominio];
  if (certo) return `Você quis dizer @${certo}?`; // só o domínio: texto de tamanho fixo cabe numa linha em 320 px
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

/** Celular é obrigatório: DDD que existe + 9 dígitos começando em 9 (aceita +55 na frente). */
export function phoneError(value: string): string {
  let digits = value.replace(/\D/g, '');
  if (digits.length === 0) return 'Informe o seu celular';
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) digits = digits.slice(2);
  if (digits.length !== 11) return 'Use o DDD e 9 dígitos';
  if (!DDDS_VALIDOS.has(Number(digits.slice(0, 2)))) return 'Esse DDD não existe';
  if (digits[2] !== '9') return 'Celular começa com 9 depois do DDD';
  if (new Set(digits.slice(3)).size === 1) return 'Esse celular não parece verdadeiro';
  return '';
}

/** Máscara enquanto digita: fixo (DD) 9999-9999 e celular (DD) 99999-9999 (o 11º dígito reorganiza o hífen). */
export function formatPhone(text: string): string {
  let all = text.replace(/\D/g, '');
  if (all.length >= 12 && all.startsWith('55')) all = all.slice(2); // colou com +55 na frente (55 sozinho é DDD do RS)
  const d = all.slice(0, 11);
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
