// Regras do cadastro: nome, e-mail, senha, celular (node scripts/test-signup-validation.mts)
import assert from 'node:assert/strict';
import {
  emailError, formatPhone, nameError, passwordChecks, passwordError, phoneError, validateSignup,
} from '../utils/signupValidation.ts';

let passed = 0;
function t(name: string, fn: () => void) { fn(); passed++; console.log('ok', name); }

t('senha: as quatro exigências aparecem na ordem da tela e nenhuma vale com campo vazio', () => {
  const c = passwordChecks('');
  assert.deepEqual(c.map((x) => x.id), ['length', 'upper', 'lower', 'digit']);
  assert.ok(c.every((x) => !x.ok));
});

t('senha: marca só o que já foi cumprido', () => {
  const ok = (p: string) => passwordChecks(p).filter((x) => x.ok).map((x) => x.id);
  assert.deepEqual(ok('abc'), ['lower']);
  assert.deepEqual(ok('ABC1'), ['upper', 'digit']);
  assert.deepEqual(ok('Abcdefg1'), ['length', 'upper', 'lower', 'digit']);
  assert.deepEqual(ok('12345678'), ['length', 'digit']);
});

t('senha: letra maiúscula com acento conta (o servidor aceita)', () => {
  assert.ok(passwordChecks('Émilia123').every((x) => x.ok));
  assert.ok(passwordChecks('éMILIA123').every((x) => x.ok));
});

t('senha: mensagem diz a primeira coisa que falta, na ordem 8 caracteres, maiúscula, minúscula, número', () => {
  assert.equal(passwordError(''), 'Crie uma senha');
  assert.equal(passwordError('Ab1'), 'Use 8 ou mais caracteres');
  assert.equal(passwordError('abcdefg1'), 'Falta uma letra maiúscula');
  assert.equal(passwordError('ABCDEFG1'), 'Falta uma letra minúscula');
  assert.equal(passwordError('Abcdefgh'), 'Falta um número');
  assert.equal(passwordError('Abcdefg1'), '');
});

t('senha: espaço e símbolo não são exigidos nem proibidos', () => {
  assert.equal(passwordError('Minha Loja 2026!'), '');
});

t('nome: vazio, curto e válido', () => {
  assert.equal(nameError(''), 'Informe o seu nome');
  assert.equal(nameError('   '), 'Informe o seu nome');
  assert.equal(nameError('Al'), 'Use pelo menos 3 letras');
  assert.equal(nameError(' Ana Souza '), '');
});

t('e-mail: vazio, sem arroba, sem ponto, válido e com espaço nas pontas', () => {
  assert.equal(emailError(''), 'Informe o seu e-mail');
  assert.match(emailError('ana'), /não parece certo/);
  assert.match(emailError('ana@loja'), /não parece certo/);
  assert.match(emailError('ana @loja.com'), /não parece certo/);
  assert.equal(emailError('ana@loja.com.br'), '');
  assert.equal(emailError('  ana@loja.com.br '), '');
});
t('e-mail: ponto duplicado, dois arrobas, domínio quebrado e erro de provedor com a sugestão', () => {
  assert.match(emailError('an..a@loja.com'), /não parece certo/);
  assert.match(emailError('.ana@loja.com'), /não parece certo/);
  assert.match(emailError('ana.@loja.com'), /não parece certo/);
  assert.match(emailError('ana@@loja.com'), /não parece certo/);
  assert.match(emailError('ana@loja.c'), /não parece certo/);
  assert.match(emailError('ana@-loja.com'), /não parece certo/);
  assert.match(emailError('ana@loja..com'), /não parece certo/);
  assert.match(emailError('ana@gmial.com'), /quis dizer @gmail\.com\?/);
  assert.match(emailError('Ana.Souza@GMAIL.CON'), /quis dizer @gmail\.com\?/);
  assert.match(emailError('ana@hotmial.com'), /quis dizer @hotmail\.com\?/);
  assert.ok(emailError('ana.paula.silva.santos.com.nome.muito.longo@gmial.com').length <= 30); // nunca passa de uma linha
  assert.equal(emailError('Ana.Souza@Gmail.com'), '');
  assert.equal(emailError('a_b-c+d@empresa.com.br'), '');
});

t('celular: obrigatório, com DDD que existe e 9 dígitos começando em 9', () => {
  assert.equal(phoneError(''), 'Informe o seu celular');
  assert.equal(phoneError('(  )'), 'Informe o seu celular');
  assert.match(phoneError('(34) 9999'), /Use o DDD e 9 dígitos/);
  assert.match(phoneError('(34) 3215-1035'), /Use o DDD e 9 dígitos/); // fixo não vale
  assert.match(phoneError('(34) 99999-00001'), /Use o DDD e 9 dígitos/);
  assert.match(phoneError('(10) 99999-0000'), /Esse DDD não existe/);
  assert.match(phoneError('(20) 99999-0000'), /Esse DDD não existe/);
  assert.match(phoneError('(34) 89999-0000'), /começa com 9/);
  assert.match(phoneError('(34) 99999-9999'), /não parece verdadeiro/);
  assert.match(phoneError('(34) 90000-0000'), /não parece verdadeiro/);
  assert.equal(phoneError('(34) 99999-0000'), '');
  assert.equal(phoneError('34999990000'), '');
  assert.equal(phoneError('+55 34 99999-0000'), '');
  assert.equal(phoneError('(55) 99999-0001'), ''); // DDD 55 existe (RS)
  assert.equal(phoneError('(11) 98765-4321'), '');
});
t('celular: a máscara acompanha a digitação, aceita colar com símbolos e corta em 11 dígitos', () => {
  assert.equal(formatPhone(''), '');
  assert.equal(formatPhone('3'), '(3');
  assert.equal(formatPhone('34'), '(34');
  assert.equal(formatPhone('349'), '(34) 9');
  assert.equal(formatPhone('3499'), '(34) 99');
  assert.equal(formatPhone('3499999'), '(34) 9999-9');
  assert.equal(formatPhone('349999999'), '(34) 9999-999');
  assert.equal(formatPhone('34999990000'), '(34) 99999-0000');
  assert.equal(formatPhone('+55 (34) 99999-0000 999'), '(34) 99999-0000'); // +55 colado é tirado
  assert.equal(formatPhone('5599999000'), '(55) 9999-9000'); // digitando, 55 é o DDD do RS
  assert.equal(formatPhone('3432151035'), '(34) 3215-1035');
});

t('formulário: só devolve os campos com problema', () => {
  const bom = { fullName: 'Ana Souza', email: 'ana@loja.com', password: 'Abcdefg1', phone: '(34) 99999-0000' };
  assert.deepEqual(validateSignup(bom), {});
  const ruim = { fullName: '', email: 'x', password: 'abc', phone: '(34) 99' };
  assert.deepEqual(Object.keys(validateSignup(ruim)).sort(), ['email', 'fullName', 'password', 'phone']);
  assert.deepEqual(Object.keys(validateSignup({ ...bom, phone: '' })), ['phone']); // celular é obrigatório
  assert.deepEqual(Object.keys(validateSignup({ ...bom, email: 'ana@' })), ['email']);
});

console.log(`\n${passed} testes passaram`);
