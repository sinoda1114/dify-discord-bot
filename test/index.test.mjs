import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, mock, test } from 'node:test';
import worker from '../src/index.ts';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const ENDPOINT = 'https://dify.example/v1/chat-messages';
const env = {
  DISCORD_PUBLIC_KEY: publicKey
    .export({ type: 'spki', format: 'der' })
    .subarray(-32)
    .toString('hex'),
  DIFY_API_KEY: 'test-dify-key',
  DIFY_API_ENDPOINT: ENDPOINT,
};
const command = {
  id: 'i1',
  type: 2,
  application_id: 'app1',
  token: 'interaction-token',
  member: { user: { id: '42' } },
  data: { options: [{ value: '秘密の質問' }] },
};

let logs;
let calls;
let difyReply;

beforeEach(() => {
  logs = [];
  calls = [];
  difyReply = () => Response.json({ answer: 'こんにちは' });
  for (const level of ['log', 'error']) {
    mock.method(console, level, (...args) => logs.push(JSON.stringify(args)));
  }
  mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init, body: JSON.parse(init.body) });
    return String(url) === ENDPOINT ? difyReply() : new Response(null, { status: 204 });
  });
});
afterEach(() => mock.restoreAll());

async function send(payload, { envOverride = {}, tamper = false } = {}) {
  const body = JSON.stringify(payload);
  const timestamp = '1700000000';
  const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString('hex');
  const pending = [];
  const response = await worker.fetch(
    new Request('https://bot.example/', {
      method: 'POST',
      headers: { 'x-signature-ed25519': signature, 'x-signature-timestamp': timestamp },
      body: tamper ? body + ' ' : body,
    }),
    { ...env, ...envOverride },
    { waitUntil: (promise) => pending.push(promise) }
  );
  await Promise.all(pending);
  return { response, followups: calls.filter((c) => c.url !== ENDPOINT) };
}

test('POST 以外は 405、署名なしと改ざんは 401 で、外部には何も送らない', async () => {
  const get = await worker.fetch(new Request('https://bot.example/'), env, {});
  assert.equal(get.status, 405);
  const unsigned = await worker.fetch(
    new Request('https://bot.example/', { method: 'POST', body: '{}' }),
    env,
    {}
  );
  assert.equal(unsigned.status, 401);
  assert.equal((await send(command, { tamper: true })).response.status, 401);
  assert.equal(calls.length, 0);
});

test('PING に PONG を返す', async () => {
  const { response } = await send({ type: 1 });
  assert.deepEqual(await response.json(), { type: 1 });
});

test('コマンドには「考え中」を返し、Dify の回答を本人宛てに送る', async () => {
  const { response, followups } = await send(command);
  assert.equal((await response.json()).type, 5);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-dify-key');
  assert.equal(calls[0].body.query, '秘密の質問');
  assert.equal(calls[0].body.user, '42');
  assert.equal(followups.length, 1);
  assert.equal(followups[0].url, 'https://discord.com/api/v10/webhooks/app1/interaction-token');
  assert.equal(followups[0].body.content, '<@42>さん、こんにちは');
});

test('DM から使っても答える', async () => {
  const { member, ...rest } = command;
  const { followups } = await send({ ...rest, user: member.user });
  assert.equal(followups[0].body.content, '<@42>さん、こんにちは');
});

test('回答に @everyone があっても、通知は質問した本人だけに飛ぶ', async () => {
  difyReply = () => Response.json({ answer: '@everyone <@99>' });
  const { followups } = await send(command);
  assert.deepEqual(followups[0].body.allowed_mentions, { parse: [], users: ['42'] });
});

test('長い回答は 2000 文字以内に収め、省略したことを示す', async () => {
  difyReply = () => Response.json({ answer: 'あ'.repeat(5000) });
  const { followups } = await send({ ...command, member: { user: { id: '1'.repeat(20) } } });
  assert.ok(followups[0].body.content.length <= 2000);
  assert.match(followups[0].body.content, /以下省略/);
});

test('Dify が失敗したら、失敗したことを伝える', async () => {
  difyReply = () => new Response('', { status: 500 });
  const { followups } = await send(command);
  assert.equal(followups.length, 1);
  assert.match(followups[0].body.content, /応答の取得に失敗しました/);
});

test('Dify が答えないときは、waitUntil の上限の 30 秒より前に打ち切る', async () => {
  const timeout = mock.method(AbortSignal, 'timeout', () => AbortSignal.abort());
  difyReply = () => {
    throw calls[0].init.signal.reason;
  };
  const { followups } = await send(command);
  assert.ok(timeout.mock.calls[0].arguments[0] < 30000);
  assert.match(followups[0].body.content, /応答の取得に失敗しました/);
});

test('返信用トークンと会話の本文をログに残さない', async () => {
  await send(command);
  const all = logs.join('\n');
  assert.ok(logs.length > 0);
  for (const secret of ['interaction-token', '秘密の質問', 'こんにちは', 'test-dify-key']) {
    assert.ok(!all.includes(secret), secret);
  }
});

test('接続先が未設定なら、その場でエラーを返す', async () => {
  const { response } = await send(command, { envOverride: { DIFY_API_ENDPOINT: '' } });
  const { type, data } = await response.json();
  assert.equal(type, 4);
  assert.match(data.content, /DIFY_API_ENDPOINT/);
  assert.equal(calls.length, 0);
});
