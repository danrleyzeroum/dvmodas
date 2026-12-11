import { jsonResponse, optionsResponse } from '../_lib/proxy-utils.js';

export async function onRequestGet({ env }) {
  const apiKey = typeof env?.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  return jsonResponse({ hasDefaultKey: Boolean(apiKey) });
}

export async function onRequestOptions() {
  return optionsResponse();
}
