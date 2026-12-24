import { admin, APP_URL, getSecret } from '../_shared/common.ts';
import { handleWebhook } from './webhook.ts';

Deno.serve(async (req: Request) => {
  return handleWebhook(req, {
    getSecret,
    rpc: (fn, params) => admin().rpc(fn, params),
    getDb: () => admin(),
    appUrl: APP_URL,
    fetchFn: fetch,
  });
});
