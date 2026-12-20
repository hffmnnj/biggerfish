import { expect, test } from "bun:test";
import { eligibleUrl, publicFetch, publicIPv4 } from "./public-fetch.ts";

test("the benchmark only resolves globally routable IPv4 addresses", () => {
  for (const address of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.31.255.1", "192.0.2.5", "192.31.196.1", "192.52.193.1", "192.175.48.1",
    "192.168.1.1", "198.18.0.1", "203.0.113.1", "224.0.0.1", "::1",
  ]) expect(publicIPv4(address)).toBe(false);
  expect(publicIPv4("93.184.216.34")).toBe(true);
});

test("only a previously returned public URL with no credential fields is eligible", () => {
  const result = "https://example.com/reference?q=sqlite";
  expect(eligibleUrl(result, new Set([result]), () => false)?.href).toBe(result);
  expect(eligibleUrl(result, new Set(), () => false)).toBeNull();
  expect(eligibleUrl(result, new Set([result]), () => true)).toBeNull();
  for (const url of [
    "file:///example.txt", "https://127.0.0.1/example", "https://portal.internal/",
    "https://user:pass@example.com/", "https://example.com:8443/",
    "https://example.com/reference?UserID=test", "https://example.com/reference?api_key=test",
  ]) expect(eligibleUrl(url, new Set([url]), () => false)).toBeNull();
});

test("unknown or benchmark-excluded URLs return a denial without a fetch", async () => {
  const result = "https://example.com/reference";
  expect(await publicFetch(result, new Set(), () => false)).toMatchObject({ status: "url_denied" });
  expect(await publicFetch(result, new Set([result]), () => true)).toMatchObject({ status: "url_denied" });
});
