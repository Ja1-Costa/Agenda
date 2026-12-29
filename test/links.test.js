// Telefones, links oficiais do WhatsApp, modelos de mensagem e regras de validação (funções puras).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPhone, normalizePhone } from '../server/phone.js';
import { firstName, renderTemplate, VARIABLES, waLink } from '../server/whatsapp.js';
import { parse, v } from '../server/validate.js';
import { DEFAULT_TEMPLATES } from '../server/defaults.js';

test('normalização de telefones brasileiros para E.164', () => {
  const cases = {
    '(11) 98765-4321': '+5511987654321',
    '11987654321': '+5511987654321',
    '+55 11 98765-4321': '+5511987654321',
    '0055 11 98765 4321': '+5511987654321',
    '011 98765-4321': '+5511987654321',
    '0 41 11 98765-4321': '+5511987654321',   // prefixo de operadora
    '(11) 8765-4321': '+5511987654321',        // celular antigo ganha o 9
    '(11) 3456-7890': '+551134567890',         // fixo continua com 8 dígitos
    '21 99999 0000': '+5521999990000',
    '+351 912 345 678': '+351912345678',       // outro país
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normalizePhone(input), want, input);
  for (const bad of ['', '123', '(00) 98765-4321', '(11) 1234-567', 'abc', null]) assert.equal(normalizePhone(bad), null, String(bad));
  assert.equal(formatPhone('+5511987654321'), '(11) 98765-4321');
});

test('mesmo número escrito de formas diferentes vira a mesma chave (sem cadastro duplicado)', () => {
  const variants = ['(11) 98765-4321', '+5511987654321', '011987654321', '11 8765-4321'];
  assert.equal(new Set(variants.map(normalizePhone)).size, 1);
});

test('link oficial wa.me: só dígitos e texto codificado', () => {
  const url = waLink('+5511987654321', 'Olá, Ana! Horários em https://x.com/?r=abc&b=1 — até já 😊');
  assert.ok(url.startsWith('https://wa.me/5511987654321?text='));
  const text = new URL(url).searchParams.get('text');
  assert.equal(text, 'Olá, Ana! Horários em https://x.com/?r=abc&b=1 — até já 😊');
  assert.ok(!url.includes(' ') && !url.includes('+55'));
  assert.throws(() => waLink('123', 'x'));
});

test('modelos: variáveis substituídas; as desconhecidas ficam visíveis para revisão', () => {
  assert.equal(renderTemplate('Oi [primeiro_nome], [nada] em [data]', { primeiro_nome: 'Ana', data: '' }), 'Oi Ana, [nada] em ');
  assert.equal(renderTemplate('[nome]', { nome: '$& [data]' }), '$& [data]', 'o nome do cliente não é interpretado como modelo');
  for (const reason of ['recovery', 'confirmation', 'slot_freed']) {
    const t = DEFAULT_TEMPLATES.find((x) => x.reason === reason), all = Object.fromEntries(Object.keys(VARIABLES).map((k) => [k, 'x']));
    assert.ok(!renderTemplate(t.body, all).includes('['), `${reason} só usa variáveis que existem`);
  }
  assert.deepEqual([firstName('  Ana Maria '), firstName(''), firstName(null)], ['Ana', '', '']);
});

test('validação: nada é convertido por sorte', () => {
  const num = v.number(0, 100), bad = [null, undefined, '', ' ', [], [5], {}, '5', '5abc', true, NaN, Infinity, -1, 101];
  for (const x of bad) assert.ok(num(x).error, String(x));
  assert.deepEqual([num(0).value, num(10.005).value, num(99.999).value], [0, 10.01, 100]);
  assert.ok(v.int(1, 5)(1.5).error && v.bool()('true').error && v.date()('2027-02-29').error && v.date()('2028-02-29').value);
  assert.equal(v.text(20)('a\u0000b\u202Ec\n').value, 'abc');
  for (const x of ['javascript:alert(1)', 'http://x.com', '//x.com', 'x.com', null]) assert.ok(v.url()(x).error, String(x));
  assert.throws(() => parse([], {}), { status: 400 });
  assert.throws(() => parse({ a: 'x' }, { a: v.bool(), b: v.id() }, { required: ['b'] }), (e) => e.status === 400 && Object.keys(e.fields).join() === 'a,b');
  assert.deepEqual(parse(JSON.parse('{"__proto__": {"a": true}, "x": 1}'), { a: v.bool() }), {}, 'só campos próprios e conhecidos');
});
