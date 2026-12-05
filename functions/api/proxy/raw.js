import { handleFeedProxyRequest } from '../../_lib/feedProxy.mjs';

export function onRequest(context) {
    return handleFeedProxyRequest(context.request);
}
