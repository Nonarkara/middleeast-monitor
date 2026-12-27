import { handleAircraftRequest } from '../_lib/aircraft.mjs';

export function onRequest(context) {
    return handleAircraftRequest(context.request);
}
