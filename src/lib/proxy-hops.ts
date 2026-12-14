/** Reverse proxies in front of Uptime that append to X-Forwarded-For. 0: clients connect directly. */
export const trustedProxyHops = () => Math.max(0, Math.trunc(Number(process.env.UPTIME_TRUSTED_PROXY_HOPS)) || 0);
