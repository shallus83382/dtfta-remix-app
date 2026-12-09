import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../../shopify.server";
import { createExternalApiHeaders } from "../external-api.server";
import { normalizeDtftaProduct, resolveProductKeyFromApiProduct } from "../dtfta-products.server";
import { buildNormalizeInputFromApiProduct } from "../catalog-product";
import { normalizeApiVariants } from "./helpers";
import type {
  CustomizeSubmitResult,
  PrintableAreaPayload,
  ProductWithApiFields,
  ArtworkUrlPayload,
  VariantRetailPrice,
} from "./types";

export async function loadCustomizeProduct({ request }: LoaderFunctionArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const url = new URL(request.url);
  const productKeyParam = url.searchParams.get("productKey") ?? "";
  const productIdParam = url.searchParams.get("productId") ?? "";

  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const headers = createExternalApiHeaders("", { "X-Shop": shop });

  let apiProduct: ProductWithApiFields | null = null;

  try {
    const res = await fetch(
      `${API_BASE}/products/get?shop_id=${encodeURIComponent(shop)}`,
      { headers }
    );

    const response = await res.json().catch(() => ({}));
    const rawProducts: ProductWithApiFields[] = Array.isArray(response?.data)
      ? response.data
      : [];

    if (rawProducts.length > 0) {
      apiProduct =
        rawProducts.find((p) => String(p.id) === String(productIdParam)) ??
        rawProducts.find((p) => p.productKey === productKeyParam) ??
        rawProducts.find((p) => {
          const resolved = resolveProductKeyFromApiProduct({
            id: p.id,
            model: p.model,
            productKey: p.productKey,
          });
          return resolved === productKeyParam;
        }) ??
        null;
    }
  } catch {
    apiProduct = null;
  }

  const normalizedSource = apiProduct
    ? normalizeDtftaProduct({
        ...buildNormalizeInputFromApiProduct(apiProduct),
        variants: normalizeApiVariants(apiProduct.variants),
      })
    : null;

  const product = normalizedSource;

  return {
    shopDomain: shop,
    productKey: apiProduct?.productKey ?? productKeyParam ?? product?.productKey ?? product?.key ?? "",
    productId: String(apiProduct?.id ?? productIdParam ?? productKeyParam ?? ""),
    product,
    productName: product?.name ?? "Product",
  };
}

function collectArtworkUrls(formData: FormData) {
  const artworkUrls: Record<string, string> = {};

  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("artwork_")) continue;
    const placement = key.replace("artwork_", "");

    if (typeof value === "string" && value.trim()) {
      artworkUrls[placement] = value;
    }
  }

  return artworkUrls;
}

function parseArtworkUrlsPayload(raw: string): Record<string, ArtworkUrlPayload> {
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid artworkUrls payload");
  }
  return parsed as Record<string, ArtworkUrlPayload>;
}

function parsePrintableAreas(raw: string): PrintableAreaPayload[] {
  const parsed = JSON.parse(raw);

  if (!Array.isArray(parsed)) {
    throw new Error("Invalid printableAreas payload");
  }

  return parsed;
}

function parseVariantRetailPrices(raw: string): VariantRetailPrice[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("Invalid variantPrices payload");
  }

  return parsed.map((item): VariantRetailPrice => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Invalid variantPrices entry");
    }

    const entry = item as Record<string, unknown>;
    if (typeof entry.sku !== "string" || typeof entry.price !== "string") {
      throw new Error("Each variant price requires a SKU and price");
    }

    return { sku: entry.sku, price: entry.price };
  });
}

function attachArtworkToPrintableAreas({
  printableAreas,
  flatArtworkUrls,
  artworkUrlsPayload,
  selectedColor,
}: {
  printableAreas: PrintableAreaPayload[];
  flatArtworkUrls: Record<string, string>;
  artworkUrlsPayload: Record<string, ArtworkUrlPayload>;
  selectedColor: string;
}): PrintableAreaPayload[] {
  return printableAreas.map((area) => {
    const colorPlacementKey = `${selectedColor}_${area.placement}`;
    const fallbackPlacementKey = area.placement;
    const payloadArtwork = artworkUrlsPayload[colorPlacementKey]?.artworkUrl ?? "";
    const artwork =
      payloadArtwork ||
      (flatArtworkUrls[colorPlacementKey] ??
        flatArtworkUrls[fallbackPlacementKey] ??
        area.artwork ??
        "");

    const payloadRegion = artworkUrlsPayload[colorPlacementKey]?.designableRegion;
    const payloadPrintSize = artworkUrlsPayload[colorPlacementKey]?.printSize;

    return {
      ...area,
      artwork,
      designableRegion: payloadRegion ?? area.designableRegion,
      printSize: payloadPrintSize ?? area.printSize,
    };
  });
}

function stripPrintableAreaArtwork(printableAreas: PrintableAreaPayload[]): PrintableAreaPayload[] {
  return printableAreas.map((area) => ({
    ...area,
    artwork: "",
  }));
}

export async function publishCustomizeProduct({
  request,
}: ActionFunctionArgs): Promise<CustomizeSubmitResult> {
  if (request.method !== "POST") {
    return { ok: false, error: "Method not allowed" };
  }

  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const shop = session.shop;

  const productKey = String(formData.get("productKey") || "");
  const title = String(formData.get("title") || "") || undefined;
  const productId = String(formData.get("productId") || "");
  const printPlan = String(formData.get("printPlan") || "");
  const printableAreasRaw = String(formData.get("printableAreas") || "[]");
  const artworkUrlsRaw = String(formData.get("artworkUrls") || "{}");
  const variantPricesRaw = formData.get("variantPrices");

  const selectedColor = String(formData.get("selectedColor") || "");

  if (!productKey.trim()) {
    return { ok: false, error: "Missing product key" };
  }

  const flatArtworkUrls = collectArtworkUrls(formData);

  let printableAreas: PrintableAreaPayload[] = [];
  let artworkUrlsPayload: Record<string, ArtworkUrlPayload> = {};
  let variantPrices: VariantRetailPrice[] | undefined;
  try {
    printableAreas = parsePrintableAreas(printableAreasRaw);
    artworkUrlsPayload = parseArtworkUrlsPayload(artworkUrlsRaw);
    if (typeof variantPricesRaw === "string") {
      variantPrices = parseVariantRetailPrices(variantPricesRaw);
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid customize payload",
    };
  }

  const printableAreasWithArtwork = attachArtworkToPrintableAreas({
    printableAreas,
    flatArtworkUrls,
    artworkUrlsPayload,
    selectedColor,
  });
  const printableAreasWithoutArtwork = stripPrintableAreaArtwork(printableAreasWithArtwork);

  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop,
    productKey,
    productId,
    title,
    printPlan,
    artworkUrls: artworkUrlsPayload,
    printableAreas: printableAreasWithoutArtwork,
    selectedColor,
    selectedColorName: "",
    ...(variantPrices !== undefined ? { variantPrices } : {}),
    selectedVariantId: "",
    selectedVariantSku: "",
  };

  const headers = createExternalApiHeaders(payload, { "X-Shop": shop });

  try {
    const res = await fetch(
      `${API_BASE.replace(/\/$/, "")}/products/create-in-shopify-signed`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }
    );

    const rawBody = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = rawBody.trim() ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok || !data || data.success !== true) {
      const message = typeof data?.message === "string" ? data.message.trim() : "";
      const detail = typeof data?.error === "string" ? data.error.trim() : "";
      let errorMessage =
        [message, detail].filter((part, index, parts) => part && parts.indexOf(part) === index).join("\n") ||
        (!data
          ? "The product was not created. The upload was rejected because the design images were too large."
          : `Request failed: ${res.status}`);
      const errors = data?.errors;
      if (errors && typeof errors === "object" && !Array.isArray(errors)) {
        const parts = Object.entries(errors as Record<string, unknown>).map(([key, val]) => {
          const msg = Array.isArray(val) ? val.join(" ") : String(val);
          return `${key}: ${msg}`;
        });
        if (parts.length) {
          errorMessage = `${errorMessage} — ${parts.join("; ")}`;
        }
      }
      return {
        ok: false,
        error: errorMessage,
      };
    }

    const responseData = data.data;
    const shopifyData =
      responseData && typeof responseData === "object"
        ? (responseData as { shopify?: { product?: { id?: string } }; product?: { id?: string } })
        : undefined;

    return {
      ok: true,
      productId:
        shopifyData?.shopify?.product?.id ??
        shopifyData?.product?.id ??
        "",
      productKey,
      handle: typeof data.handle === "string" ? data.handle : undefined,
    };
  } catch (error) {
    return { ok: false, error: String(error) };
  }
}

function parseApiResponseError(
  res: Response,
  rawText: string,
  data: Record<string, unknown> | null,
  fallbackMessage: string
): string {
  const message = typeof data?.message === "string" ? data.message.trim() : "";
  const detail = typeof data?.error === "string" ? data.error.trim() : "";
  let errorMsg = [message, detail].filter(Boolean).join(" — ");

  const errors = data?.errors;
  if (errors && typeof errors === "object") {
    if (Array.isArray(errors)) {
      const parts = errors
        .map((e) => {
          if (typeof e === "string") return e;
          if (e && typeof e === "object") {
            const field = (e as any).field
              ? Array.isArray((e as any).field)
                ? (e as any).field.join(".")
                : String((e as any).field)
              : "";
            const msg = (e as any).message || JSON.stringify(e);
            return field ? `${field}: ${msg}` : msg;
          }
          return String(e);
        })
        .filter(Boolean);
      if (parts.length) {
        errorMsg = errorMsg ? `${errorMsg} (${parts.join("; ")})` : parts.join("; ");
      }
    } else {
      const parts = Object.entries(errors as Record<string, unknown>).map(([key, val]) => {
        const msg = Array.isArray(val) ? val.join(" ") : String(val);
        return `${key}: ${msg}`;
      });
      if (parts.length) {
        errorMsg = errorMsg ? `${errorMsg} (${parts.join("; ")})` : parts.join("; ");
      }
    }
  }

  if (errorMsg) {
    return errorMsg;
  }

  if (!res.ok) {
    if (res.status === 413) {
      return "Payload too large (HTTP 413) — the design images exceed the server upload limit. Please try using smaller image files.";
    }
    const cleanText = rawText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (cleanText) {
      return `Backend error (HTTP ${res.status}): ${cleanText.slice(0, 250)}`;
    }
    return `Backend error (HTTP ${res.status}: ${res.statusText || "Request failed"})`;
  }

  return fallbackMessage;
}

export async function publishCustomizeInit(formData: FormData, shop: string) {
  const productKey = String(formData.get("productKey") || "");
  const title = String(formData.get("title") || "") || undefined;
  const productId = String(formData.get("productId") || "");
  const printPlan = String(formData.get("printPlan") || "");
  const printableAreasRaw = String(formData.get("printableAreas") || "[]");
  const artworkUrlsRaw = String(formData.get("artworkUrls") || "{}");
  const variantPricesRaw = formData.get("variantPrices");
  const selectedColor = String(formData.get("selectedColor") || "");

  if (!productKey.trim()) {
    return { ok: false as const, error: "Missing product key" };
  }

  const flatArtworkUrls = collectArtworkUrls(formData);
  const printableAreas = parsePrintableAreas(printableAreasRaw);
  const artworkUrlsPayload = parseArtworkUrlsPayload(artworkUrlsRaw);
  let selectedVariantSkus: string[];
  try {
    const rawSelectedVariantSkus = formData.get("selectedVariantSkus");
    const parsedSelectedVariantSkus =
      typeof rawSelectedVariantSkus === "string"
        ? JSON.parse(rawSelectedVariantSkus)
        : null;
    if (
      !Array.isArray(parsedSelectedVariantSkus) ||
      parsedSelectedVariantSkus.some(
        (sku) => typeof sku !== "string" || !sku.trim()
      )
    ) {
      throw new Error("Selected product variants are missing or invalid.");
    }
    selectedVariantSkus = Array.from(
      new Set(parsedSelectedVariantSkus.map((sku: string) => sku.trim()))
    );
    if (!selectedVariantSkus.length) {
      throw new Error("Select at least one variant before adding the product.");
    }
  } catch (error) {
    return {
      ok: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Selected product variants are invalid.",
    };
  }
  let variantPrices: VariantRetailPrice[] | undefined;
  if (typeof variantPricesRaw === "string") {
    variantPrices = parseVariantRetailPrices(variantPricesRaw);
  }

  const printableAreasWithArtwork = attachArtworkToPrintableAreas({
    printableAreas,
    flatArtworkUrls,
    artworkUrlsPayload,
    selectedColor,
  });
  const printableAreasWithoutArtwork = stripPrintableAreaArtwork(printableAreasWithArtwork);

  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop,
    productKey,
    productId,
    title,
    printPlan,
    artworkUrls: artworkUrlsPayload,
    printableAreas: printableAreasWithoutArtwork,
    selectedColor,
    selectedColorName: "",
    ...(variantPrices !== undefined ? { variantPrices } : {}),
    selectedVariantSkus,
    selectedVariantId: "",
    selectedVariantSku: "",
  };

  const headers = createExternalApiHeaders(payload, { "X-Shop": shop });

  try {
    const res = await fetch(
      `${API_BASE.replace(/\/$/, "")}/products/publish/init`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }
    );

    const rawText = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = rawText.trim() ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok || !data || data.success !== true) {
      return {
        ok: false as const,
        error: parseApiResponseError(res, rawText, data, "Failed to initialize product in Shopify."),
      };
    }

    return {
      ok: true as const,
      data: data.data,
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Failed to connect to backend",
    };
  }
}

export async function publishCustomizeMediaBatch(
  customProductId: number,
  mockups: Array<{ placement: string; color: string; data_url: string }>,
  shop: string
) {
  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop,
    custom_product_id: customProductId,
    mockups,
  };

  const headers = createExternalApiHeaders(payload, { "X-Shop": shop });

  try {
    const res = await fetch(
      `${API_BASE.replace(/\/$/, "")}/products/publish/media-batch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }
    );

    const rawText = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = rawText.trim() ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok || !data || data.success !== true) {
      return {
        ok: false as const,
        error: parseApiResponseError(res, rawText, data, "Failed to upload media batch."),
      };
    }

    return {
      ok: true as const,
      data: data.data,
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Failed to upload media batch",
    };
  }
}

export async function publishCustomizeBatch(
  customProductId: number,
  batchIndex: number,
  batchSize: number,
  shop: string
) {
  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop,
    custom_product_id: customProductId,
    batch_index: batchIndex,
    batch_size: batchSize,
  };

  const headers = createExternalApiHeaders(payload, { "X-Shop": shop });

  try {
    const res = await fetch(
      `${API_BASE.replace(/\/$/, "")}/products/publish/variants-batch`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }
    );

    const rawText = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = rawText.trim() ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok || !data || data.success !== true) {
      return {
        ok: false as const,
        error: parseApiResponseError(res, rawText, data, `Failed to create variant batch ${batchIndex + 1}.`),
      };
    }

    return {
      ok: true as const,
      data: data.data,
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : `Network error on batch ${batchIndex + 1}`,
    };
  }
}

export async function publishCustomizeFinalize(customProductId: number, shop: string) {
  const API_BASE = process.env.EXTERNAL_API_BASE || "/api";
  const payload = {
    shop,
    custom_product_id: customProductId,
  };

  const headers = createExternalApiHeaders(payload, { "X-Shop": shop });

  try {
    const res = await fetch(
      `${API_BASE.replace(/\/$/, "")}/products/publish/finalize`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }
    );

    const rawText = await res.text();
    let data: Record<string, unknown> | null = null;
    try {
      data = rawText.trim() ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      data = null;
    }

    if (!res.ok || !data || data.success !== true) {
      return {
        ok: false as const,
        error: parseApiResponseError(res, rawText, data, "Failed to finalize product setup in Shopify."),
      };
    }

    return {
      ok: true as const,
      data: data.data,
    };
  } catch (error) {
    return {
      ok: false as const,
      error: error instanceof Error ? error.message : "Failed to finalize product",
    };
  }
}
