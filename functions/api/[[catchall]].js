export async function onRequest(context) {
  const url = new URL(context.request.url);
  const targetUrl = new URL(url.pathname + url.search, 'https://rasdapi-qpnltdn8.back4.app');
  return fetch(new Request(targetUrl, context.request));
}
