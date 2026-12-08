import type { useAppBridge } from "@shopify/app-bridge-react";

type ShopifyAppBridge = ReturnType<typeof useAppBridge>;

export async function isDtftaThemeEmbedActive(
  shopify: ShopifyAppBridge
): Promise<boolean> {
  const extensions = await shopify.app.extensions();
  return extensions.some(
    (extension) =>
      extension.type === "theme_app_extension" &&
      extension.activations.some(
        (activation) =>
          "handle" in activation &&
          activation.handle === "dtfta-embed" &&
          "status" in activation &&
          activation.status === "active"
      )
  );
}
