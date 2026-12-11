function resolveBaseUrl() {
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL;
  }
  if (typeof window !== "undefined") {
    const { hostname, port } = window.location;
    if (hostname === "localhost" || hostname === "127.0.0.1") {
      return port === "5173" ? "http://localhost:3000" : "";
    }
  }
  return "https://gossip-production-5ef5.up.railway.app";
}

const BASE_URL = resolveBaseUrl();

export default BASE_URL;
