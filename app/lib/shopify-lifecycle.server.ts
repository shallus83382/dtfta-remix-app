import type { Session } from "@shopify/shopify-api";
import { ApiVersion } from "@shopify/shopify-app-react-router/server";
import { createExternalApiHeaders } from "./external-api.server";

type SyncWebhookOptions = {
  endpoint?: string;
  topic: string;
  shop: string;
  payload?: Record<string, unknown> | null;
  extraHeaders?: Record<string, string>;
};

async function sendWebhookToLaravel({
  endpoint = "/webhooks/shopify",
  topic,
  shop,
  payload = null,
  extraHeaders = {},
}: SyncWebhookOptions) {
  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const url = `${API_BASE.replace(/\/$/, "")}${endpoint}`;

  const headers = {
    ...createExternalApiHeaders(payload ?? "", {
      "X-Shopify-Topic": topic,
      "X-Shop": shop,
      ...extraHeaders,
    }),
    ...(payload ? { "Content-Type": "application/json" } : {}),
  };

  const response = await fetch(url, {
    method: "POST",
    headers,
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });

  if (!response.ok) {
    console.error(
      `Laravel webhook sync failed for topic "${topic}":`,
      response.status,
      await response.text()
    );
  }

  return response;
}

async function getShopData(session: Session) {
  try {
    const shopRes = await fetch(
      `https://${session.shop}/admin/api/${ApiVersion.October25}/shop.json`,
      {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          "X-Shopify-Access-Token": session.accessToken || "",
        },
      }
    );

    if (!shopRes.ok) {
      console.error("Failed to fetch shop data from Shopify:", shopRes.status);
      return null;
    }

    return await shopRes.json();
  } catch (err) {
    console.error("Failed to fetch shop data:", err);
    return null;
  }
}

export async function syncInstallToLaravel(
  session: Session,
  options?: {
    endpoint?: string;
    extraPayload?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  }
) {
  if (!session.shop) throw new Error("Missing session.shop");
  if (!session.accessToken) throw new Error("Missing session.accessToken");

  const shopPayload = await getShopData(session);
  const fetchedDomain = shopPayload?.shop?.myshopify_domain ?? null;

  if (!fetchedDomain) {
    throw new Error("Failed to validate Shopify session via /shop.json");
  }

  if (fetchedDomain !== session.shop) {
    throw new Error(
      `Shop mismatch: session.shop=${session.shop}, fetched=${fetchedDomain}`,
    );
  }

  const payload = {
    shop_domain: fetchedDomain,
    shopify_access_token: session.accessToken,
    shop_name: shopPayload?.shop?.name || null,
    shop_email: shopPayload?.shop?.email || null,
    shop_owner: shopPayload?.shop?.shop_owner || null,
    ...options?.extraPayload,
  };

  return sendWebhookToLaravel({
    endpoint: options?.endpoint,
    topic: "app/installed",
    shop: fetchedDomain,
    payload,
    extraHeaders: options?.extraHeaders,
  });
}

export async function syncShopAccessTokenToLaravel(session: Session) {
  if (!session.shop) throw new Error("Missing session.shop");
  if (!session.accessToken) throw new Error("Missing session.accessToken");

  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop_domain: session.shop,
    shopify_access_token: session.accessToken,
  };
  const response = await fetch(
    `${API_BASE.replace(/\/$/, "")}/shops/token-refresh`,
    {
      method: "POST",
      headers: createExternalApiHeaders(payload, { "X-Shop": session.shop }),
      body: JSON.stringify(payload),
    }
  );
  const result = await response.json().catch(() => null);

  if (!response.ok || result?.success !== true) {
    const message =
      typeof result?.message === "string"
        ? result.message
        : `Failed to refresh the backend Shopify token (HTTP ${response.status}).`;
    throw new Error(message);
  }
}

export async function syncUninstallToLaravel(
  shop: string,
  options?: {
    endpoint?: string;
    extraPayload?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  }
) {
  try {
    return await sendWebhookToLaravel({
      endpoint: options?.endpoint,
      topic: "app/uninstalled",
      shop,
      payload: options?.extraPayload ?? null,
      extraHeaders: options?.extraHeaders,
    });
  } catch (err) {
    console.error("Failed to sync uninstall to Laravel:", err);
    throw err;
  }
}

export async function syncShopifyTopicToLaravel(
  topic: string,
  shop: string,
  payload?: Record<string, unknown>,
  options?: {
    endpoint?: string;
    extraHeaders?: Record<string, string>;
  }
) {
  try {
    return await sendWebhookToLaravel({
      endpoint: options?.endpoint,
      topic,
      shop,
      payload: payload ?? null,
      extraHeaders: options?.extraHeaders,
    });
  } catch (err) {
    console.error(`Failed to sync topic "${topic}" to Laravel:`, err);
    throw err;
  }
}