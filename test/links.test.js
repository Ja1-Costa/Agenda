// Telefones, links oficiais do WhatsApp e modelos de mensagem.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPhone, normalizePhone } from '../server/phone.js';
import { missingVariables, renderTemplate, waLink } from '../server/whatsapp.js';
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

test('modelos: variáveis substituídas, faltantes ficam visíveis para revisão', () => {
  const recovery = DEFAULT_TEMPLATES.find((t) => t.reason === 'recovery').body;
  const out = renderTemplate(recovery, { primeiro_nome: 'Ana', empresa: 'Navalha & Tinta', link_agendamento: 'https://n.example/?r=t' });
  assert.equal(out, 'Olá, Ana! Tudo bem? Já faz um tempinho desde seu último atendimento aqui na Navalha & Tinta. Caso queira renovar o visual, você pode conferir nossos horários disponíveis: https://n.example/?r=t');
  const conf = renderTemplate(DEFAULT_TEMPLATES.find((t) => t.reason === 'confirmation').body, { primeiro_nome: 'Ana', empresa: 'X' });
  assert.deepEqual(missingVariables(conf), ['data', 'hora']);
  assert.equal(DEFAULT_TEMPLATES.length, 4);
});
