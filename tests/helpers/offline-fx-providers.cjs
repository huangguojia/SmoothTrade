// Simulate provider outages in the isolated server while preserving the normal finance API.
const fetchResource = globalThis.fetch;
globalThis.fetch = (input,options) => {
  const host = new URL(input.url || input).hostname;
  if (['open.er-api.com','api.frankfurter.dev'].includes(host)) return Promise.resolve(new Response('',{status:503}));
  return fetchResource(input,options);
};
