import { InteractionResponseType, InteractionType, verifyKey } from 'discord-interactions';

interface Env {
  DISCORD_PUBLIC_KEY: string;
  DIFY_API_KEY: string;
  /** チャット API の URL 全体（例: https://<host>/v1/chat-messages） */
  DIFY_API_ENDPOINT: string;
}

interface DifyResponse {
  answer: string;
}

interface DifyRequestBody {
  inputs: Record<string, unknown>;
  query: string;
  user: string;
  response_mode: 'blocking';
  conversation_id: string | null;
  stream: boolean;
}

class DifyAPIError extends Error {
  constructor(status: number) {
    super(`Dify API error: ${status}`);
    this.name = 'DifyAPIError';
  }
}

// waitUntil の処理は応答から 30 秒で打ち切られる。失敗の通知を送る時間を残す。
const DIFY_TIMEOUT_MS = 25000;
// Discord の上限は 2000 文字。メンションと省略の注記の分を空けておく。
const MAX_ANSWER_LENGTH = 1900;
const TRUNCATED_NOTE = '…（長いため以下省略）';

const ERROR_MESSAGES = {
  FETCH_FAILED: '申し訳ありません。応答の取得に失敗しました。',
  GENERAL_ERROR: (message: string) => `エラーが発生しました: ${message}`,
} as const;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    headers: { 'Content-Type': 'application/json' },
  });
}

async function sendFollowupMessage(
  applicationId: string,
  token: string,
  content: string,
  mentionUserIds: string[] = []
): Promise<void> {
  const response = await fetch(`https://discord.com/api/v10/webhooks/${applicationId}/${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // AI の回答に含まれる @everyone などで通知が飛ばないよう、宛先を限定する
    body: JSON.stringify({ content, allowed_mentions: { parse: [], users: mentionUserIds } }),
  });

  if (!response.ok) {
    throw new Error(`Failed to send followup message: ${response.status}`);
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }

      const signature = request.headers.get('x-signature-ed25519');
      const timestamp = request.headers.get('x-signature-timestamp');
      const body = await request.text();

      if (!signature || !timestamp || !env.DISCORD_PUBLIC_KEY) {
        console.error('Missing verification headers or DISCORD_PUBLIC_KEY');
        return new Response('Missing verification headers', { status: 401 });
      }

      const isValid = await verifyKey(body, signature, timestamp, env.DISCORD_PUBLIC_KEY);
      if (!isValid) {
        console.error('Invalid signature');
        return new Response('Invalid signature', { status: 401 });
      }

      // interaction には返信用トークンと会話の本文が入っているので、全体をログに出さない
      const interaction = JSON.parse(body);
      console.log('Received interaction:', { id: interaction.id, type: interaction.type });

      if (interaction.type === InteractionType.PING) {
        return jsonResponse({ type: InteractionResponseType.PONG });
      }

      if (interaction.type === InteractionType.APPLICATION_COMMAND) {
        try {
          if (!env.DIFY_API_ENDPOINT) {
            throw new Error('DIFY_API_ENDPOINT is not configured');
          }
          if (!env.DIFY_API_KEY) {
            throw new Error('DIFY_API_KEY is not configured');
          }

          // サーバー内では member.user、DM では user に入る
          const userId: string = (interaction.member?.user ?? interaction.user).id;
          const difyRequestBody: DifyRequestBody = {
            inputs: {},
            query: interaction.data?.options?.[0]?.value ?? '',
            user: userId,
            response_mode: 'blocking',
            conversation_id: null,
            stream: false,
          };

          // Discord は 3 秒以内の応答を求めるので、先に「考え中」を返して残りは裏で処理する
          ctx.waitUntil(
            (async () => {
              try {
                const difyResponse = await fetch(env.DIFY_API_ENDPOINT, {
                  method: 'POST',
                  headers: {
                    Authorization: `Bearer ${env.DIFY_API_KEY}`,
                    'Content-Type': 'application/json',
                  },
                  body: JSON.stringify(difyRequestBody),
                  signal: AbortSignal.timeout(DIFY_TIMEOUT_MS),
                });

                if (!difyResponse.ok) {
                  throw new DifyAPIError(difyResponse.status);
                }

                const { answer } = (await difyResponse.json()) as DifyResponse;
                const text =
                  answer.length > MAX_ANSWER_LENGTH
                    ? answer.slice(0, MAX_ANSWER_LENGTH) + TRUNCATED_NOTE
                    : answer;
                await sendFollowupMessage(
                  interaction.application_id,
                  interaction.token,
                  `<@${userId}>さん、${text}`,
                  [userId]
                );
              } catch (error) {
                console.error('Dify API error:', error);
                await sendFollowupMessage(
                  interaction.application_id,
                  interaction.token,
                  ERROR_MESSAGES.FETCH_FAILED
                );
              }
            })()
          );

          return jsonResponse({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          });
        } catch (error) {
          console.error('Initial response error:', error);
          return jsonResponse({
            type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE,
            data: {
              content: ERROR_MESSAGES.GENERAL_ERROR(
                error instanceof Error ? error.message : '不明なエラー'
              ),
            },
          });
        }
      }

      return new Response('Unknown interaction type', { status: 400 });
    } catch (error) {
      console.error('Worker error:', error);
      return new Response('Internal Server Error', { status: 500 });
    }
  },
};
