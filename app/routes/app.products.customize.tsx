import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LoaderFunctionArgs, ActionFunctionArgs } from "react-router";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import {
  AppProvider as PolarisAppProvider,
  Page,
  Card,
  BlockStack,
  Badge,
  InlineStack,
  Checkbox,
  List,
  Text,
  Modal,
  DropZone,
  Thumbnail,
  Scrollable,
  TextField,
  ProgressBar,
  useMediaQuery,
} from "@shopify/polaris";
import translations from "@shopify/polaris/locales/en.json";
import CustomizeCanvasSection from "../components/product-customize/CustomizeCanvasSection";
import ArtworkLayersPanel from "../components/product-customize/ArtworkLayersPanel";
import type { DesignLayerSummary } from "../lib/product-customize/design-layer-summary";
import ColorSelector from "../components/product-customize/ColorSelector";
import VariantInclusionCheckbox from "../components/product-customize/VariantInclusionCheckbox";
import ProductMeta from "../components/product-customize/ProductMeta";
import AppHeroBanner from "../common/AppHeroBanner";
import { useProductCustomize } from "../lib/product-customize/useProductCustomize";
import type { MultiPlacementPreview } from "../lib/product-customize/mockup-composer";
import {
  loadCustomizeProduct,
  publishCustomizeProduct,
} from "../lib/product-customize/customize-product.server";
import {
  formatVariantPrice,
  normalizePlacementKey,
  parseVariantPrice,
} from "../lib/product-customize/helpers";
import {
  brandColors,
  brandPrimaryButtonBg,
  brandPrimaryCtaShadow,
} from "../lib/brand-theme";

export const loader = async (args: LoaderFunctionArgs) => {
  return loadCustomizeProduct(args);
};

export const action = async (args: ActionFunctionArgs) => {
  return publishCustomizeProduct(args);
};

export function shouldRevalidate({
  formMethod,
  defaultShouldRevalidate,
}: {
  formMethod?: string;
  defaultShouldRevalidate: boolean;
}) {
  // Reloading the customizer after Add to Store clears the result before it can be shown.
  if (formMethod === "POST") return false;
  return defaultShouldRevalidate;
}

type LoaderData = Awaited<ReturnType<typeof loader>>;

type VariantPriceStore = {
  storageKey: string;
  prices: Record<string, string>;
};

function getVariantPriceStorageKey(productKey: string): string {
  return `dtfta:variant-retail-prices:${productKey}`;
}

function getVariantPriceKey(colorCode: string, size: string): string {
  return JSON.stringify([
    colorCode.trim().toLowerCase(),
    size.trim().toLowerCase(),
  ]);
}

function togglePriceSelection(
  selected: string[],
  activeValue: string,
  value: string
): string[] {
  const currentSelection = selected.length
    ? selected
    : activeValue
      ? [activeValue]
      : [];
  return currentSelection.includes(value)
    ? currentSelection.filter((item) => item !== value)
    : [...currentSelection, value];
}

function isValidRetailPrice(value: string): boolean {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return false;
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 && price <= 999999.99;
}

function parseStoredVariantPrices(raw: string | null): Record<string, string> {
  if (raw === null) return {};

  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Saved variant prices are not a valid object.");
  }

  const entries = Object.entries(parsed);
  const prices: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (typeof value !== "string") {
      throw new Error("Saved variant prices contain an invalid value.");
    }
    prices[key] = value;
  }

  return prices;
}

export default function ProductCustomize() {
  const acceptedArtworkMimeTypes = "image/svg+xml,image/png,image/jpeg,image/jpg,image/gif,image/webp,image/avif,image/bmp,image/tiff";
  const [canvasActions, setCanvasActions] = useState<{
    addText: () => void;
    addImage: (file: File) => Promise<void>;
    addImageFromUrl: (
      url: string,
      options?: { libraryArtworkId?: string }
    ) => Promise<void>;
    deleteSelected: () => void;
    deleteLayer: (layerId: string) => void;
    clear: () => void;
  } | null>(null);
  const [isImageModalOpen, setIsImageModalOpen] = useState(false);
  const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false);
  const [previewData, setPreviewData] =
    useState<MultiPlacementPreview | null>(null);
  const [previewPlacement, setPreviewPlacement] = useState<string>("");
  const [previewColor, setPreviewColor] = useState<string>("");
  const [previewZoom, setPreviewZoom] = useState<number>(1);
  const [isBuildingPreview, setIsBuildingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const PREVIEW_ZOOM_MIN = 0.5;
  const PREVIEW_ZOOM_MAX = 3;
  const PREVIEW_ZOOM_STEP = 0.25;
  const [apiArtworkAssets, setApiArtworkAssets] = useState<
    Array<{ id: string; name: string; url: string; createdAt?: string; source?: string }>
  >([]);
  const [isLoadingArtwork, setIsLoadingArtwork] = useState(false);
  const [isUploadingArtwork, setIsUploadingArtwork] = useState(false);
  const [artworkLoadError, setArtworkLoadError] = useState<string | null>(null);
  const [artworkCursor, setArtworkCursor] = useState("");
  const [hasMoreArtwork, setHasMoreArtwork] = useState(false);
  const [artworkType, setArtworkType] = useState<"all" | "svg" | "raster">("all");
  const [artworkSort, setArtworkSort] = useState<"recent" | "name_asc" | "name_desc">("recent");
  const [artworkSearch, setArtworkSearch] = useState("");
  const [designLayers, setDesignLayers] = useState<DesignLayerSummary[]>([]);
  /** Design layers per placement, including placements that are not on screen. */
  const [layersByPlacement, setLayersByPlacement] = useState<
    Record<string, DesignLayerSummary[]>
  >({});
  const [selectedSize, setSelectedSize] = useState("");
  const [artworkTargetColors, setArtworkTargetColors] = useState<string[] | null>(null);
  const [artworkTargetSizes, setArtworkTargetSizes] = useState<string[] | null>(null);
  const [priceSelectedSizes, setPriceSelectedSizes] = useState<string[]>([]);
  const [priceSelectedColors, setPriceSelectedColors] = useState<string[]>([]);
  const [variantPriceStore, setVariantPriceStore] =
    useState<VariantPriceStore | null>(null);
  const [variantPriceStorageError, setVariantPriceStorageError] = useState<{
    storageKey: string;
    message: string;
  } | null>(null);
  const clearedPriceStorageKeys = useRef(new Set<string>());

  const loaderData = useLoaderData<LoaderData>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  /** Below ~1040px the three-column studio layout stacks (matches Polaris stacked content breakpoint). */
  const isStudioStacked = useMediaQuery("(max-width: 1040px)");

  const productKey =
    loaderData.productKey ||
    searchParams.get("productKey") ||
    searchParams.get("productId") ||
    "";
  const variantPriceStorageKey = getVariantPriceStorageKey(productKey);
  const storedVariantPrices = useMemo(
    () =>
      variantPriceStore?.storageKey === variantPriceStorageKey
        ? variantPriceStore.prices
        : {},
    [variantPriceStore, variantPriceStorageKey]
  );
  const isVariantPriceStoreReady =
    variantPriceStore?.storageKey === variantPriceStorageKey;
  const currentVariantPriceStorageError =
    variantPriceStorageError?.storageKey === variantPriceStorageKey
      ? variantPriceStorageError.message
      : null;

  useEffect(() => {
    try {
      const savedPrices = parseStoredVariantPrices(
        window.localStorage.getItem(variantPriceStorageKey)
      );
      setVariantPriceStore({
        storageKey: variantPriceStorageKey,
        prices: savedPrices,
      });
      setVariantPriceStorageError(null);
    } catch (error) {
      setVariantPriceStore({
        storageKey: variantPriceStorageKey,
        prices: {},
      });
      setVariantPriceStorageError({
        storageKey: variantPriceStorageKey,
        message:
          error instanceof Error
            ? `Could not load saved variant prices: ${error.message}`
            : "Could not load saved variant prices from this browser.",
      });
    }
  }, [variantPriceStorageKey]);

  const product = loaderData.product;
  const productName = loaderData.productName;
  const listingImages: Array<{ id: string; name: string; url: string }> = [];

  const imageLibrary = useMemo(() => {
    const combined = [
      ...apiArtworkAssets,
      ...listingImages.filter((listingImage) => !apiArtworkAssets.some((asset) => asset.url === listingImage.url)),
    ];

    const isSvg = (url: string, name: string) => {
      const clean = url.split("?")[0]?.split("#")[0] ?? "";
      return clean.toLowerCase().endsWith(".svg") || name.toLowerCase().endsWith(".svg");
    };

    const typeFiltered = combined.filter((item) => {
      if (artworkType === "all") return true;
      const svg = isSvg(item.url, item.name);
      return artworkType === "svg" ? svg : !svg;
    });

    const searchTerm = artworkSearch.trim().toLowerCase();
    const searched = searchTerm
      ? typeFiltered.filter((item) => item.name.toLowerCase().includes(searchTerm))
      : typeFiltered;

    const sorted = [...searched].sort((a, b) => {
      if (artworkSort === "name_asc") return a.name.localeCompare(b.name);
      if (artworkSort === "name_desc") return b.name.localeCompare(a.name);
      const aTime = "createdAt" in a && typeof a.createdAt === "string" ? Date.parse(a.createdAt) : 0;
      const bTime = "createdAt" in b && typeof b.createdAt === "string" ? Date.parse(b.createdAt) : 0;
      return bTime - aTime;
    });

    return sorted;
  }, [apiArtworkAssets, artworkSearch, artworkSort, artworkType, listingImages]);

  const printAreas = useMemo(
    () =>
      (product?.print_areas ?? [])
        .filter((area) => area.is_active)
        .sort((a, b) => a.display_order - b.display_order),
    [product]
  );

  const variantPricesForPublish = useMemo(() => {
    const activeVariants = (product?.variants ?? []).filter(
      (variant) => variant.is_active !== false
    );
    const knownPrices = activeVariants
      .map((variant) => parseVariantPrice(variant.price))
      .filter((price): price is number => price !== null);
    const productPrice = parseVariantPrice(product?.price);
    const fallbackBasePrice =
      productPrice ?? (knownPrices.length ? Math.min(...knownPrices) : null);
    const printTotal = printAreas.reduce((total, area) => {
      const placementKey = normalizePlacementKey(area.title);
      if (!layersByPlacement[placementKey]?.length) return total;
      return total + (parseVariantPrice(area.price) ?? 0);
    }, 0);

    return activeVariants.flatMap((variant) => {
      const sku = variant.sku.trim();
      const savedPrice =
        storedVariantPrices[getVariantPriceKey(variant.colorCode, variant.size)];
      const variantBasePrice =
        parseVariantPrice(variant.price) ?? fallbackBasePrice;
      const defaultPrice =
        variantBasePrice === null
          ? null
          : (variantBasePrice + printTotal).toFixed(2);
      const price = isValidRetailPrice(savedPrice ?? "")
        ? Number(savedPrice).toFixed(2)
        : defaultPrice;

      return sku && price !== null ? [{ sku, price }] : [];
    });
  }, [product?.variants, product?.price, printAreas, storedVariantPrices, layersByPlacement]);

  const {
    fetcher,
    placement,
    selectedColor,
    availableColors,
    selectedPrintArea,
    selectedRegion,
    selectedPrintSize,
    getCanvasStateForPlacement,
    handleCanvasReady,
    handlePrintSizeChange,
    handleRegionChange,
    handlePlacementChange,
    handleColorChange,
    handleAddToStore,
    isPublishing,
    publishNotice,
    publishProgress,
    isThemeEmbedSetupOpen,
    closeThemeEmbedSetup,
    themeEditorUrl,
    isBillingSetupOpen,
    closeBillingSetup,
    setArtworkLibraryIdForPlacement,
    buildCurrentPreview,
  } = useProductCustomize({
    shopDomain: loaderData.shopDomain,
    productKey,
    productName,
    productId: loaderData.productId,
    printAreas,
    variants: product?.variants ?? [],
    colorMockups: product?.color_mockups,
    defaultColor: product?.variants?.[0]?.colorCode ?? "",
    variantPrices: variantPricesForPublish,
    selectedSize,
    artworkTargetColors,
    artworkTargetSizes,
  });

  const selectedColorVariantPrices = useMemo(() => {
    if (!selectedColor) return null;

    const variants = (product?.variants ?? []).filter(
      (v) => v.is_active !== false && v.colorCode === selectedColor
    );
    if (!variants.length) return null;

    const sizeOrder = product?.sizes ?? [];
    const colorName =
      availableColors.find((c) => c.colorCode === selectedColor)?.colorName ??
      variants[0]?.colorName ??
      selectedColor;

    const currency = product?.currency ?? "USD";
    const items = variants
      .map((variant) => {
        const price = parseVariantPrice(variant.price) ?? 0; // TODO: Remove ?? 20 when API returns variant prices.
        return {
          size: variant.size,
          priceLabel: formatVariantPrice(price, currency),
        };
      })
      .sort((a, b) => {
        const ai = sizeOrder.indexOf(a.size);
        const bi = sizeOrder.indexOf(b.size);
        if (ai !== -1 && bi !== -1) return ai - bi;
        if (ai !== -1) return -1;
        if (bi !== -1) return 1;
        return a.size.localeCompare(b.size);
      });

    return { colorName, items };
  }, [product?.variants, product?.sizes, product?.currency, selectedColor, availableColors]);

  const printAreaPriceItems = useMemo(() => {
    const currency = product?.currency ?? "USD";
    return printAreas
      .map((area) => {
        const price = parseVariantPrice(area.price);
        if (price === null) return null;
        return {
          title: area.title,
          priceLabel: formatVariantPrice(price, currency),
        };
      })
      .filter((item): item is { title: string; priceLabel: string } => item !== null);
  }, [printAreas, product?.currency]);

  const selectedSizeVariants = useMemo(() => {
    if (!selectedColor) return [];
    return (product?.variants ?? [])
      .filter((variant) => variant.is_active !== false && variant.colorCode === selectedColor)
      .sort((a, b) => {
        const sizeOrder = product?.sizes ?? [];
        const ai = sizeOrder.indexOf(a.size);
        const bi = sizeOrder.indexOf(b.size);
        if (ai !== -1 && bi !== -1) return ai - bi;
        if (ai !== -1) return -1;
        if (bi !== -1) return 1;
        return a.size.localeCompare(b.size);
      });
  }, [product?.variants, product?.sizes, selectedColor]);

  useEffect(() => {
    if (!selectedSizeVariants.length) {
      setSelectedSize("");
      return;
    }
    setSelectedSize((current) =>
      selectedSizeVariants.some((variant) => variant.size === current)
        ? current
        : selectedSizeVariants[0].size
    );
  }, [selectedSizeVariants]);

  const costBreakdown = useMemo(() => {
    const currency = product?.currency ?? "USD";
    const variants = (product?.variants ?? []).filter(
      (variant) => variant.is_active !== false
    );
    const pricedVariants = variants
      .map((variant) => parseVariantPrice(variant.price))
      .filter((price): price is number => price !== null);
    const selectedVariant = selectedSizeVariants.find(
      (variant) => variant.size === selectedSize
    );
    const selectedVariantPrice =
      parseVariantPrice(selectedVariant?.price) ??
      parseVariantPrice(product?.price) ??
      (pricedVariants.length ? Math.min(...pricedVariants) : null);

    const basePrice =
      parseVariantPrice(product?.price) ??
      (pricedVariants.length ? Math.min(...pricedVariants) : selectedVariantPrice);
    const variantSurcharge =
      selectedVariantPrice !== null && basePrice !== null
        ? Math.max(0, selectedVariantPrice - basePrice)
        : 0;
    const placementCosts = printAreas.flatMap((area) => {
      const placementKey = normalizePlacementKey(area.title);
      if (!layersByPlacement[placementKey]?.length) return [];
      const charge = parseVariantPrice(area.price) ?? 0;
      return [
        {
          title: area.title,
          charge,
          label: charge > 0 ? formatVariantPrice(charge, currency) : "Included",
        },
      ];
    });
    const printTotal = placementCosts.reduce((sum, item) => sum + item.charge, 0);
    const totalStoreCost =
      selectedVariantPrice !== null ? selectedVariantPrice + printTotal : null;

    return {
      basePrice,
      variantSurcharge,
      selectedVariantPrice,
      placementCosts,
      printTotal,
      totalStoreCost,
      currency,
    };
  }, [
    product?.price,
    product?.variants,
    product?.currency,
    selectedSizeVariants,
    selectedSize,
    printAreas,
    layersByPlacement,
  ]);

  const priceTargetColors = priceSelectedColors.length
    ? priceSelectedColors
    : selectedColor
      ? [selectedColor]
      : [];
  const priceTargetSizes = priceSelectedSizes.length
    ? priceSelectedSizes
    : selectedSize
      ? [selectedSize]
      : [];
  const priceTargetVariants = useMemo(
    () => {
      const targetColors = priceSelectedColors.length
        ? priceSelectedColors
        : selectedColor
          ? [selectedColor]
          : [];
      const targetSizes = priceSelectedSizes.length
        ? priceSelectedSizes
        : selectedSize
          ? [selectedSize]
          : [];

      return (product?.variants ?? []).filter(
        (variant) =>
          variant.is_active !== false &&
          targetColors.includes(variant.colorCode) &&
          targetSizes.includes(variant.size)
      );
    },
    [
      product?.variants,
      priceSelectedColors,
      priceSelectedSizes,
      selectedColor,
      selectedSize,
    ]
  );
  const selectedRetailPrice = useMemo(() => {
    const activeVariants = (product?.variants ?? []).filter(
      (variant) => variant.is_active !== false
    );
    const knownPrices = activeVariants
      .map((variant) => parseVariantPrice(variant.price))
      .filter((price): price is number => price !== null);
    const fallbackBasePrice =
      parseVariantPrice(product?.price) ??
      (knownPrices.length ? Math.min(...knownPrices) : null);
    const prices = priceTargetVariants.map((variant) => {
      const savedPrice =
        storedVariantPrices[getVariantPriceKey(variant.colorCode, variant.size)];
      if (savedPrice !== undefined) return savedPrice;

      const variantPrice =
        parseVariantPrice(variant.price) ?? fallbackBasePrice;
      return variantPrice === null
        ? ""
        : (variantPrice + costBreakdown.printTotal).toFixed(2);
    });

    return prices.length && prices.every((price) => price === prices[0])
      ? prices[0]
      : "";
  }, [
    product?.variants,
    product?.price,
    priceTargetVariants,
    storedVariantPrices,
    costBreakdown.printTotal,
  ]);

  const handleRetailPriceChange = useCallback(
    (value: string) => {
      const nextPrices = { ...storedVariantPrices };
      priceTargetVariants.forEach((variant) => {
        nextPrices[getVariantPriceKey(variant.colorCode, variant.size)] = value;
      });
      setVariantPriceStore({
        storageKey: variantPriceStorageKey,
        prices: nextPrices,
      });

      try {
        window.localStorage.setItem(
          variantPriceStorageKey,
          JSON.stringify(nextPrices)
        );
        setVariantPriceStorageError(null);
      } catch {
        setVariantPriceStorageError({
          storageKey: variantPriceStorageKey,
          message: "Could not save this retail price in this browser.",
        });
      }
    },
    [
      storedVariantPrices,
      priceTargetVariants,
      variantPriceStorageKey,
    ]
  );

  const handlePriceColorChange = useCallback(
    (colorCode: string, additive = false) => {
      setPriceSelectedColors((current) =>
        additive
          ? togglePriceSelection(current, selectedColor, colorCode)
          : []
      );
      handleColorChange(colorCode);
    },
    [handleColorChange, selectedColor]
  );

  const handlePriceSizeChange = useCallback(
    (size: string, additive: boolean) => {
      setPriceSelectedSizes((current) =>
        additive ? togglePriceSelection(current, selectedSize, size) : []
      );
      setSelectedSize(size);
    },
    [selectedSize]
  );

  const artworkColorsForPublish =
    artworkTargetColors ?? (selectedColor ? [selectedColor] : []);
  const artworkSizesForPublish =
    artworkTargetSizes ?? (selectedSize ? [selectedSize] : []);
  const artworkSizeOptions = useMemo(
    () => [...new Set(selectedSizeVariants.map((variant) => variant.size))],
    [selectedSizeVariants]
  );
  const artworkColorOptions = useMemo(
    () => availableColors.map((color) => color.colorCode),
    [availableColors]
  );
  const selectedArtworkSizeCount = artworkSizeOptions.filter((size) =>
    artworkSizesForPublish.includes(size)
  ).length;
  const selectedArtworkColorCount = artworkColorOptions.filter((colorCode) =>
    artworkColorsForPublish.includes(colorCode)
  ).length;

  const handleArtworkColorToggle = useCallback(
    (colorCode: string) => {
      setArtworkTargetColors((current) => {
        const selected = current ?? (selectedColor ? [selectedColor] : []);
        return selected.includes(colorCode)
          ? selected.filter((item) => item !== colorCode)
          : [...selected, colorCode];
      });
    },
    [selectedColor]
  );

  const handleArtworkColorsToggleAll = useCallback(() => {
    setArtworkTargetColors((current) => {
      const selected = current ?? (selectedColor ? [selectedColor] : []);
      const allSelected = artworkColorOptions.every((colorCode) =>
        selected.includes(colorCode)
      );
      return allSelected ? [] : artworkColorOptions;
    });
  }, [artworkColorOptions, selectedColor]);

  const handleArtworkSizeToggle = useCallback(
    (size: string) => {
      setArtworkTargetSizes((current) => {
        const selected = current ?? (selectedSize ? [selectedSize] : []);
        return selected.includes(size)
          ? selected.filter((item) => item !== size)
          : [...selected, size];
      });
    },
    [selectedSize]
  );

  const handleArtworkSizesToggleAll = useCallback(() => {
    setArtworkTargetSizes((current) => {
      const selected = current ?? (selectedSize ? [selectedSize] : []);
      const allSelected = artworkSizeOptions.every((size) =>
        selected.includes(size)
      );
      return allSelected
        ? selected.filter((size) => !artworkSizeOptions.includes(size))
        : [...new Set([...selected, ...artworkSizeOptions])];
    });
  }, [artworkSizeOptions, selectedSize]);

  useEffect(() => {
    setArtworkTargetColors(null);
    setArtworkTargetSizes(null);
  }, [productKey]);

  useEffect(() => {
    setDesignLayers([]);
  }, [placement]);

  const handleDesignLayersChange = useCallback(
    (layers: DesignLayerSummary[]) => {
      setDesignLayers(layers);
      const placementKey = normalizePlacementKey(placement);
      setLayersByPlacement((current) => {
        if (current[placementKey] === layers) return current;
        return { ...current, [placementKey]: layers };
      });
    },
    [placement]
  );

  useEffect(() => {
    const result = fetcher.data;
    const savedProductKey = result?.ok ? result.productKey : "";
    const cleanupId = result?.ok
      ? `${savedProductKey}:${result.productId}`
      : "";
    if (
      !savedProductKey ||
      clearedPriceStorageKeys.current.has(cleanupId)
    ) {
      return;
    }

    const savedProductStorageKey = getVariantPriceStorageKey(savedProductKey);
    try {
      window.localStorage.removeItem(savedProductStorageKey);
      if (savedProductStorageKey === variantPriceStorageKey) {
        setVariantPriceStore({
          storageKey: savedProductStorageKey,
          prices: {},
        });
      }
      setVariantPriceStorageError(null);
    } catch {
      setVariantPriceStorageError({
        storageKey: savedProductStorageKey,
        message:
          "Product was added, but saved variant prices could not be cleared from this browser.",
      });
    }
    clearedPriceStorageKeys.current.add(cleanupId);
  }, [fetcher.data, variantPriceStorageKey]);

  const activeVariantCount = (product?.variants ?? []).filter(
    (variant) => variant.is_active !== false
  ).length;
  const artworkTargetVariantCount = (product?.variants ?? []).filter(
    (variant) =>
      variant.is_active !== false &&
      artworkColorsForPublish.includes(variant.colorCode) &&
      artworkSizesForPublish.includes(variant.size)
  ).length;
  const isAddToStoreDisabled =
    isPublishing ||
    fetcher.state !== "idle" ||
    !isVariantPriceStoreReady ||
    !isValidRetailPrice(selectedRetailPrice) ||
    artworkTargetVariantCount === 0 ||
    variantPricesForPublish.length !== activeVariantCount;

  const handleLibraryArtworkBindingChange = useCallback(
    (libraryArtworkId: string | null) => {
      setArtworkLibraryIdForPlacement(placement, libraryArtworkId);
    },
    [placement, setArtworkLibraryIdForPlacement]
  );

  const handlePreview = useCallback(async () => {
    setIsPreviewModalOpen(true);
    setIsBuildingPreview(true);
    setPreviewError(null);
    setPreviewData(null);
    setPreviewZoom(1);

    try {
      const preview = await buildCurrentPreview();
      if (!preview.placements.length) {
        setPreviewError(
          "Add some artwork or text to a placement before previewing the export."
        );
        return;
      }
      setPreviewData(preview);

      const normalizedCurrent = placement;
      const initialPlacement =
        preview.placements.find((p) => p.placement === normalizedCurrent)
          ?.placement ?? preview.placements[0].placement;
      setPreviewPlacement(initialPlacement);

      const initialEntry =
        preview.placements.find((p) => p.placement === initialPlacement) ??
        preview.placements[0];
      const firstColorWithMockup = Object.entries(
        initialEntry.mockupsByColor
      ).find(([, url]) => Boolean(url))?.[0];
      setPreviewColor(
        selectedColor && initialEntry.mockupsByColor[selectedColor]
          ? selectedColor
          : firstColorWithMockup ?? selectedColor ?? ""
      );
    } catch (error) {
      setPreviewError(
        error instanceof Error ? error.message : "Failed to build preview"
      );
    } finally {
      setIsBuildingPreview(false);
    }
  }, [buildCurrentPreview, placement, selectedColor]);

  const infoPanelStyle: React.CSSProperties = {
    position: "relative",
    overflow: "hidden",
    borderRadius: 16,
    border: "1px solid rgba(255, 106, 0, 0.28)",
    background: "linear-gradient(145deg, #ffffff 0%, rgba(255, 106, 0, 0.08) 100%)",
    padding: 14,
    boxShadow: "0 14px 30px rgba(22,22,31,0.1)",
  };

  const rightPanelStyle: React.CSSProperties = {
    position: "relative",
    overflow: "hidden",
    borderRadius: 16,
    border: "1px solid rgba(255, 106, 0, 0.28)",
    background: "linear-gradient(145deg, #ffffff 0%, rgba(255, 106, 0, 0.08) 100%)",
    padding: 14,
    boxShadow: "0 14px 30px rgba(22,22,31,0.1)",
  };

  const actionButtonStyle: React.CSSProperties = {
    borderRadius: 10,
    border: "1px solid transparent",
    height: 34,
    padding: "0 12px",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    transition: "all 180ms ease",
    background: brandPrimaryButtonBg,
    color: "#ffffff",
    boxShadow: brandPrimaryCtaShadow,
  };

  const loadArtworkLibrary = useCallback(async (opts?: { append?: boolean; cursor?: string }) => {
    setIsLoadingArtwork(true);
    setArtworkLoadError(null);

    try {
      const append = Boolean(opts?.append);
      const nextCursor = opts?.cursor ?? "";
      const params = new URLSearchParams({
        limit: "60",
        cursor: nextCursor,
        search: artworkSearch.trim(),
        type: artworkType,
        sort: artworkSort,
      });

      const response = await fetch(`/app/api/artworks?${params.toString()}`);
      const payload = (await response.json()) as {
        ok?: boolean;
        error?: string;
        nextCursor?: string;
        items?: Array<{
          id?: string;
          name?: string;
          url?: string;
          createdAt?: string;
          source?: string;
        }>;
      };

      if (!response.ok || !payload?.ok) {
        throw new Error(payload?.error || "Unable to load artwork library");
      }

      const rows = Array.isArray(payload.items) ? payload.items : [];
      const normalized = rows
        .filter((row) => typeof row?.id === "string" && typeof row?.url === "string")
        .map((row) => ({
          id: row.id as string,
          name: typeof row.name === "string" && row.name.trim() ? row.name : "Artwork",
          url: row.url as string,
          createdAt: typeof row.createdAt === "string" ? row.createdAt : undefined,
          source: typeof row.source === "string" ? row.source : undefined,
        }));

      setApiArtworkAssets((prev) => {
        if (!append) return normalized;
        const merged = [...prev, ...normalized];
        const deduped = new Map<string, (typeof merged)[number]>();
        merged.forEach((item) => deduped.set(item.id, item));
        return Array.from(deduped.values());
      });
      const next = typeof payload.nextCursor === "string" ? payload.nextCursor : "";
      setArtworkCursor(next);
      setHasMoreArtwork(Boolean(next));
    } catch (error) {
      setArtworkLoadError(error instanceof Error ? error.message : "Failed to load artwork");
      if (!opts?.append) {
        setApiArtworkAssets([]);
      }
      setArtworkCursor("");
      setHasMoreArtwork(false);
    } finally {
      setIsLoadingArtwork(false);
    }
  }, [artworkSearch, artworkSort, artworkType]);

  const uploadArtwork = useCallback(
    async (file: File) => {
      setIsUploadingArtwork(true);
      setArtworkLoadError(null);

      try {
        const uploadForm = new FormData();
        uploadForm.set("file", file);
        uploadForm.set("productKey", productKey);
        uploadForm.set("placement", placement);
        uploadForm.set("colorCode", selectedColor || "");

        const response = await fetch("/app/api/artworks-upload", {
          method: "POST",
          body: uploadForm,
        });

        const payload = (await response.json()) as {
          ok?: boolean;
          error?: string;
          item?: { id?: string; name?: string; url?: string; createdAt?: string; source?: string } | null;
        };

        if (!response.ok || !payload?.ok || !payload?.item?.url) {
          throw new Error(payload?.error || "Artwork upload failed");
        }

        setApiArtworkAssets((prev) => {
          const nextItem = {
            id: String(payload.item?.id ?? `uploaded-${Date.now()}`),
            name: String(payload.item?.name ?? file.name),
            url: String(payload.item?.url ?? ""),
            createdAt: typeof payload.item?.createdAt === "string" ? payload.item.createdAt : new Date().toISOString(),
            source: typeof payload.item?.source === "string" ? payload.item.source : "upload",
          };
          const merged = [nextItem, ...prev];
          const deduped = new Map<string, (typeof merged)[number]>();
          merged.forEach((item) => deduped.set(item.id, item));
          return Array.from(deduped.values());
        });
      } catch (error) {
        setArtworkLoadError(error instanceof Error ? error.message : "Failed to upload artwork");
      } finally {
        setIsUploadingArtwork(false);
      }
    },
    [placement, productKey, selectedColor]
  );

  useEffect(() => {
    if (!isImageModalOpen) return;
    void loadArtworkLibrary({ append: false, cursor: "" });
  }, [isImageModalOpen, loadArtworkLibrary]);

  if (!productKey || !product) {
    return (
      <PolarisAppProvider i18n={translations}>
        <Page fullWidth backAction={{ url: "/app/products", content: "Products" }}>
          <Card>
            <div
              style={{
                borderRadius: 12,
                border: "1px solid #fecaca",
                backgroundColor: "#fff1f2",
                padding: 14,
              }}
            >
              <Text as="p" variant="bodyMd" fontWeight="semibold" tone="critical">
                Product required
              </Text>
              <Text as="p" tone="critical">
                Select a valid product from the Products page and click Customize.
              </Text>
            </div>
          </Card>
        </Page>
      </PolarisAppProvider>
    );
  }

  return (
    <PolarisAppProvider i18n={translations}>
      <Page
        fullWidth
        backAction={{ url: "/app/products", content: "Products" }}
      >
      <div
        style={{
          maxWidth: 1420,
          margin: "0 auto",
          width: "100%",
          minWidth: 0,
          boxSizing: "border-box",
          paddingInline: isStudioStacked ? 12 : 16,
          overflowX: "hidden",
        }}
      >
      <BlockStack gap="400">
        {publishNotice ? (
          <Card>
            <div
              style={{
                borderRadius: 12,
                border:
                  publishNotice.type === "error"
                    ? "1px solid #fecaca"
                    : "1px solid #bbf7d0",
                backgroundColor:
                  publishNotice.type === "error" ? "#fff1f2" : "#f0fdf4",
                padding: 14,
              }}
            >
              <div
                style={{
                  color: publishNotice.type === "error" ? "#b91c1c" : "#166534",
                  fontSize: 13,
                  lineHeight: 1.45,
                  whiteSpace: "pre-wrap",
                  overflowWrap: "anywhere",
                }}
              >
                {publishNotice.text}
              </div>
            </div>
          </Card>
        ) : null}

        <AppHeroBanner
          title="Product Customizer Studio"
          subtitle="Fine-tune print placement, color variants, and composition before publishing to your storefront."
          minHeight={120}
        />

        <div
          style={{
            display: "flex",
            flexDirection: isStudioStacked ? "column" : "row",
            alignItems: "stretch",
            gap: isStudioStacked ? 20 : 24,
            width: "100%",
            maxWidth: "100%",
            minWidth: 0,
            boxSizing: "border-box",
          }}
        >
          <div
            style={{
              width: "100%",
              maxWidth: isStudioStacked ? "100%" : 300,
              minWidth: isStudioStacked ? 0 : 260,
              flexShrink: 0,
              boxSizing: "border-box",
              order: isStudioStacked ? 3 : 0,
            }}
          >
            <div style={infoPanelStyle}>
              <div
                style={{
                  position: "absolute",
                  top: -26,
                  right: -20,
                  width: 84,
                  height: 84,
                  borderRadius: "50%",
                  background: "radial-gradient(circle, rgba(71,176,161,0.25) 0%, rgba(71,176,161,0) 72%)",
                  pointerEvents: "none",
                }}
              />
              <BlockStack gap="300">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h3" variant="headingSm">
                    Important product info
                  </Text>
                  <Badge tone="info">Details</Badge>
                </InlineStack>

                <Text as="p" fontWeight="semibold">
                  {productName}
                </Text>
                <Text as="p" tone="subdued">
                  {product.brand} {product.model ? `・${product.model}` : ""}
                </Text>

                <List type="bullet">
                  <List.Item>{availableColors.length} colors available</List.Item>
                  <List.Item>{printAreas.length} print placements</List.Item>
                  <List.Item>
                    {isStudioStacked
                      ? "Use Variants & options below for colors, canvas tools, and publishing."
                      : "Use right panel to configure variants"}
                  </List.Item>
                </List>

                <Text as="h3" variant="headingSm">
                    Pricing information:-
                </Text>

                {selectedColorVariantPrices ? (
                  <BlockStack gap="050">
                    <Text as="p" fontWeight="semibold">
                      {selectedColorVariantPrices.colorName}
                    </Text>
                    {selectedColorVariantPrices.items.map((item) => (
                      <Text
                        key={`${selectedColorVariantPrices.colorName}-${item.size}`}
                        as="p"
                        tone="subdued"
                        variant="bodySm"
                      >
                        {item.size.toUpperCase()}: {item.priceLabel}
                      </Text>
                    ))}
                  </BlockStack>
                ) : null}

                {printAreaPriceItems.length > 0 ? (
                  <BlockStack gap="050">
                    <Text as="p" fontWeight="semibold">
                      Print placements
                    </Text>
                    {printAreaPriceItems.map((item) => (
                      <Text key={item.title} as="p" tone="subdued" variant="bodySm">
                        {item.title}: {item.priceLabel}
                      </Text>
                    ))}
                  </BlockStack>
                ) : null}
              </BlockStack>
            </div>
          </div>

          <div
            style={{
              flex: isStudioStacked ? "0 0 auto" : 1,
              width: "100%",
              minWidth: 0,
              boxSizing: "border-box",
              order: isStudioStacked ? 1 : 0,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 8,
                minHeight: 44,
                borderRadius: 12,
                border: "1px solid #dbe3ec",
                background: "linear-gradient(180deg, #ffffff 0%, #f8fbff 100%)",
                padding: "8px 12px",
                marginBottom: 12,
                boxShadow: "0 8px 18px rgba(22,22,31,0.06)",
              }}
            >
              {printAreas.map((area) => {
                const key = normalizePlacementKey(area.title);
                const isActive = placement === key;
                return (
                  <button
                    key={area.id}
                    type="button"
                    onClick={() => handlePlacementChange(key)}
                    style={{
                      borderRadius: 999,
                      border: isActive ? "1px solid transparent" : "1px solid #cfd8e3",
                      height: 30,
                      padding: "0 12px",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                      background: isActive
                        ? brandPrimaryButtonBg
                        : "linear-gradient(180deg, #ffffff 0%, #f1f5f9 100%)",
                      color: isActive ? "#ffffff" : brandColors.text,
                      boxShadow: isActive
                        ? brandPrimaryCtaShadow
                        : "0 2px 6px rgba(22,22,31,0.08)",
                      transition: "all 150ms ease",
                    }}
                  >
                    {area.title}
                  </button>
                );
              })}
            </div>

            <CustomizeCanvasSection
              placement={placement}
              selectedColor={selectedColor}
              colorMockups={product?.color_mockups}
              selectedPrintArea={selectedPrintArea}
              selectedRegion={selectedRegion}
              selectedPrintSize={selectedPrintSize}
              initialCanvasState={getCanvasStateForPlacement(placement)}
              onCanvasReady={handleCanvasReady}
              onPrintSizeChange={handlePrintSizeChange}
              onRegionChange={handleRegionChange}
              onRegisterActions={setCanvasActions}
              onLibraryArtworkBindingChange={handleLibraryArtworkBindingChange}
              onDesignLayersChange={handleDesignLayersChange}
            />

            <div style={{ marginBottom: 16 }}>
              <Text as="p" fontWeight="semibold">
                Canvas Actions
              </Text>
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  onClick={() => canvasActions?.addText()}
                  disabled={!canvasActions}
                  style={{
                    ...actionButtonStyle,
                    cursor: !canvasActions ? "not-allowed" : "pointer",
                    opacity: !canvasActions ? 0.6 : 1,
                  }}
                >
                  Add text
                </button>

                <button
                  type="button"
                  onClick={() => setIsImageModalOpen(true)}
                  disabled={!canvasActions}
                  style={{
                    ...actionButtonStyle,
                    cursor: !canvasActions ? "not-allowed" : "pointer",
                    opacity: !canvasActions ? 0.6 : 1,
                  }}
                >
                  Add image
                </button>

                <button
                  type="button"
                  onClick={() => canvasActions?.deleteSelected()}
                  disabled={!canvasActions}
                  style={{
                    ...actionButtonStyle,
                    cursor: !canvasActions ? "not-allowed" : "pointer",
                    opacity: !canvasActions ? 0.6 : 1,
                  }}
                >
                  Delete selected
                </button>

                <button
                  type="button"
                  onClick={() => canvasActions?.clear()}
                  disabled={!canvasActions}
                  style={{
                    ...actionButtonStyle,
                    cursor: !canvasActions ? "not-allowed" : "pointer",
                    opacity: !canvasActions ? 0.6 : 1,
                  }}
                >
                  Clear
                </button>
              </div>
            </div>

            <ArtworkLayersPanel
              layers={designLayers}
              dimensionUnit={selectedPrintArea?.unit ?? ""}
              printWidth={selectedPrintSize.width}
              printHeight={selectedPrintSize.height}
              onDeleteLayer={canvasActions?.deleteLayer}
            />
          </div>

          <div
            style={{
              width: "100%",
              maxWidth: isStudioStacked ? "100%" : 340,
              minWidth: isStudioStacked ? 0 : 300,
              flexShrink: 0,
              boxSizing: "border-box",
              order: isStudioStacked ? 2 : 0,
            }}
          >
              <div style={rightPanelStyle}>
                <div
                  style={{
                    position: "absolute",
                    top: -24,
                    right: -18,
                    width: 88,
                    height: 88,
                    borderRadius: "50%",
                    background: "radial-gradient(circle, rgba(255, 106, 0, 0.2) 0%, rgba(255, 106, 0, 0) 72%)",
                    pointerEvents: "none",
                  }}
                />
                <BlockStack gap="300">
                  <InlineStack align="space-between" blockAlign="center">
                    <Text as="h3" variant="headingSm">
                      Variants & options
                    </Text>
                    <Badge tone="success">Step Flow</Badge>
                  </InlineStack>
                  <Text as="p" tone="subdued">
                    {product.brand} {product.model ? `・${product.model}` : ""}
                  </Text>

                  <ProductMeta product={product} />

                  <div>
                    <InlineStack align="space-between" blockAlign="center">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="p" fontWeight="semibold">Choose Size</Text>
                        <Checkbox
                          label="Select all"
                          disabled={artworkSizeOptions.length === 0}
                          checked={
                            artworkSizeOptions.length > 0 &&
                            selectedArtworkSizeCount === artworkSizeOptions.length
                              ? true
                              : selectedArtworkSizeCount > 0
                                ? "indeterminate"
                                : false
                          }
                          onChange={handleArtworkSizesToggleAll}
                        />
                      </InlineStack>
                      <Badge tone="info">Step 1</Badge>
                    </InlineStack>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                      {selectedSizeVariants.map((variant) => {
                        const isActive = selectedSize === variant.size;
                        const isPriceSelected = priceTargetSizes.includes(variant.size);
                        const isArtworkSelected = artworkSizesForPublish.includes(variant.size);
                        return (
                          <div
                            key={`${variant.colorCode}-${variant.size}`}
                            style={{ position: "relative" }}
                          >
                            <button
                              type="button"
                              aria-pressed={isPriceSelected}
                              title="Ctrl/Cmd-click to select for bulk pricing"
                              onClick={(event) =>
                                handlePriceSizeChange(
                                  variant.size,
                                  event.ctrlKey || event.metaKey
                                )
                              }
                              style={{
                                minWidth: 44,
                                height: 34,
                                borderRadius: 8,
                                border: isActive
                                  ? "1px solid transparent"
                                  : isPriceSelected
                                    ? "2px solid #f97316"
                                    : "1px solid #cbd5e1",
                                background: isActive
                                  ? brandPrimaryButtonBg
                                  : "#ffffff",
                                color: isActive ? "#ffffff" : brandColors.text,
                                boxShadow: isActive
                                  ? brandPrimaryCtaShadow
                                  : isPriceSelected
                                    ? "0 0 0 2px rgba(249,115,22,0.16)"
                                    : "0 1px 3px rgba(15,23,42,0.08)",
                                fontSize: 12,
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              {variant.size}
                            </button>
                            <VariantInclusionCheckbox
                              checked={isArtworkSelected}
                              label={`Include size ${variant.size} when adding to store`}
                              onChange={() => handleArtworkSizeToggle(variant.size)}
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <InlineStack align="space-between" blockAlign="center">
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="p" fontWeight="semibold">Choose Color</Text>
                        <Checkbox
                          label="Select all"
                          disabled={artworkColorOptions.length === 0}
                          checked={
                            artworkColorOptions.length > 0 &&
                            selectedArtworkColorCount === artworkColorOptions.length
                              ? true
                              : selectedArtworkColorCount > 0
                                ? "indeterminate"
                                : false
                          }
                          onChange={handleArtworkColorsToggleAll}
                        />
                      </InlineStack>
                      <Badge tone="info">Step 2</Badge>
                    </InlineStack>
                    <div style={{ marginTop: 8 }}>
                      <ColorSelector
                        colors={availableColors}
                        selectedColor={selectedColor}
                        selectedColors={priceTargetColors}
                        artworkColors={artworkColorsForPublish}
                        onChange={handlePriceColorChange}
                        onToggleArtworkColor={handleArtworkColorToggle}
                      />
                    </div>
                  </div>

                  <Text as="p" variant="bodySm" tone="subdued">
                    {"Round checks select the sizes and colors to add to your store. Ctrl/Cmd-click sizes or colors to set one retail price for multiple variants."}
                  </Text>
                  {artworkTargetVariantCount === 0 ? (
                    <Text as="p" variant="bodySm" tone="critical">
                      Select at least one size and color to add the product.
                    </Text>
                  ) : null}

                  <div
                    style={{
                      borderRadius: 12,
                      border: "1px solid #dbe3ec",
                      background: "rgba(255,255,255,0.92)",
                      padding: 12,
                    }}
                  >
                    <InlineStack align="space-between" blockAlign="center">
                      <Text as="h3" variant="headingSm">Cost breakdown</Text>
                      <Badge tone="info">
                        {priceTargetVariants.length > 1
                          ? `${priceTargetVariants.length} variants`
                          : `${selectedSize || "Size"} / ${selectedColor || "Color"}`}
                      </Badge>
                    </InlineStack>
                    <div
                      style={{
                        display: "grid",
                        gap: 8,
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: "1px solid #e5e7eb",
                      }}
                    >
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="p" variant="bodySm" tone="subdued">Base shirt cost</Text>
                        <Text as="p" variant="bodySm" fontWeight="semibold">
                          {costBreakdown.basePrice === null
                            ? "Unavailable"
                            : formatVariantPrice(costBreakdown.basePrice, costBreakdown.currency)}
                        </Text>
                      </InlineStack>
                      <InlineStack align="space-between" blockAlign="center">
                        <Text as="p" variant="bodySm" tone="subdued">Variant surcharge</Text>
                        <Text as="p" variant="bodySm" fontWeight="semibold">
                          {costBreakdown.variantSurcharge > 0
                            ? formatVariantPrice(costBreakdown.variantSurcharge, costBreakdown.currency)
                            : "Included"}
                        </Text>
                      </InlineStack>

                      {costBreakdown.placementCosts.map((placementCost) => (
                        <InlineStack
                          key={placementCost.title}
                          align="space-between"
                          blockAlign="center"
                        >
                          <Text as="p" variant="bodySm" tone="subdued">
                            {placementCost.title} print
                          </Text>
                          <Text as="p" variant="bodySm" fontWeight="semibold">
                            {placementCost.label}
                          </Text>
                        </InlineStack>
                      ))}

                      <div style={{ borderTop: "1px solid #e5e7eb", paddingTop: 8 }}>
                        <InlineStack align="space-between" blockAlign="center">
                          <Text as="p" fontWeight="semibold">Total store cost</Text>
                          <Text as="p" fontWeight="bold">
                            {costBreakdown.totalStoreCost === null
                              ? "Unavailable"
                              : formatVariantPrice(costBreakdown.totalStoreCost, costBreakdown.currency)}
                          </Text>
                        </InlineStack>
                      </div>

                      <div style={{ marginTop: 2 }}>
                        <TextField
                          label="Customer retail price"
                          helpText={
                            priceTargetVariants.length > 1
                              ? `Saved for all ${priceTargetVariants.length} selected variants in this browser.`
                              : "Saved for this color and size in this browser."
                          }
                          type="number"
                          value={selectedRetailPrice}
                          placeholder={
                            priceTargetVariants.length > 1 && !selectedRetailPrice
                              ? "Enter one price for all selected variants"
                              : undefined
                          }
                          prefix={costBreakdown.currency === "USD" ? "$" : undefined}
                          onChange={handleRetailPriceChange}
                          disabled={!isVariantPriceStoreReady || !priceTargetVariants.length}
                          error={
                            selectedRetailPrice !== "" &&
                            !isValidRetailPrice(selectedRetailPrice)
                              ? "Enter a valid price with up to 2 decimal places."
                              : undefined
                          }
                          autoComplete="off"
                          monospaced
                        />
                        {currentVariantPriceStorageError ? (
                          <Text as="p" tone="critical" variant="bodySm">
                            {currentVariantPriceStorageError}
                          </Text>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handlePreview()}
                    disabled={isBuildingPreview}
                    style={{
                      borderRadius: 10,
                      border: "1px solid #cbd5e1",
                      height: 40,
                      width: "100%",
                      padding: "0 14px",
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: isBuildingPreview ? "not-allowed" : "pointer",
                      transition: "all 180ms ease",
                      background: isBuildingPreview
                        ? "#e2e8f0"
                        : "linear-gradient(180deg, #ffffff 0%, #f1f5f9 100%)",
                      color: brandColors.text,
                      boxShadow: "0 4px 10px rgba(15,23,42,0.08)",
                    }}
                  >
                    {isBuildingPreview ? "Generating preview..." : "Preview"}
                  </button>

                  <button
                    type="button"
                    onClick={handleAddToStore}
                    disabled={isAddToStoreDisabled}
                    style={{
                      borderRadius: 10,
                      border: "1px solid transparent",
                      height: 40,
                      width: "100%",
                      padding: "0 14px",
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: isAddToStoreDisabled ? "not-allowed" : "pointer",
                      transition: "all 180ms ease",
                      background:
                        isAddToStoreDisabled
                          ? "#cbd5e1"
                          : brandPrimaryButtonBg,
                      color: "#ffffff",
                      boxShadow:
                        isAddToStoreDisabled
                          ? "none"
                          : brandPrimaryCtaShadow,
                    }}
                  >
                    {isPublishing ? "Adding to Store..." : "Add to Store"}
                  </button>
                  {publishProgress && isPublishing ? (
                    <div style={{ marginTop: 8 }}>
                      <BlockStack gap="100">
                        <InlineStack align="space-between">
                          <Text as="span" variant="bodySm" fontWeight="medium">
                            {publishProgress.message}
                          </Text>
                          <Text as="span" variant="bodySm" tone="subdued">
                            {publishProgress.percent}%
                          </Text>
                        </InlineStack>
                        <ProgressBar progress={publishProgress.percent} size="small" tone="primary" />
                      </BlockStack>
                    </div>
                  ) : null}
                  {isVariantPriceStoreReady &&
                  variantPricesForPublish.length !== activeVariantCount ? (
                    <Text as="p" tone="critical" variant="bodySm">
                      Retail prices could not be prepared for every product variant. Check the catalog prices and SKUs.
                    </Text>
                  ) : null}
                </BlockStack>
              </div>
          </div>
        </div>
        <div style={{ marginBottom: 36 }} />
      </BlockStack>
      </div>
      <Modal
        open={isImageModalOpen}
        onClose={() => setIsImageModalOpen(false)}
        title="Add image to customizer"
        primaryAction={{
          content: "Close",
          onAction: () => setIsImageModalOpen(false),
        }}
      >
        <Modal.Section>
          <BlockStack gap="300">
            <Text as="p" tone="subdued">
              Drag and drop new artwork, or choose an image from this listing library.
            </Text>
            <DropZone
              allowMultiple={false}
              accept={acceptedArtworkMimeTypes}
              onDrop={(_dropFiles, acceptedFiles) => {
                const nextFile = acceptedFiles[0];
                if (!nextFile) return;
                void uploadArtwork(nextFile);
              }}
            >
              <DropZone.FileUpload actionHint="Accepts SVG, PNG, JPG, GIF, WEBP, AVIF and more" />
            </DropZone>
            {isUploadingArtwork ? (
              <Text as="p" tone="subdued">
                Uploading artwork...
              </Text>
            ) : null}

            <Text as="h4" variant="headingSm">
              Image library
            </Text>
            <InlineStack gap="200" blockAlign="center">
              <input
                type="text"
                value={artworkSearch}
                onChange={(event) => setArtworkSearch(event.target.value)}
                placeholder="Search artworks..."
                style={{
                  flex: 1,
                  minWidth: 160,
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  height: 32,
                  padding: "0 10px",
                  fontSize: 12,
                }}
              />
              <select
                value={artworkType}
                onChange={(event) => setArtworkType(event.target.value as "all" | "svg" | "raster")}
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  height: 32,
                  padding: "0 8px",
                  fontSize: 12,
                }}
              >
                <option value="all">All types</option>
                <option value="svg">SVG only</option>
                <option value="raster">Raster only</option>
              </select>
              <select
                value={artworkSort}
                onChange={(event) =>
                  setArtworkSort(event.target.value as "recent" | "name_asc" | "name_desc")
                }
                style={{
                  border: "1px solid #cbd5e1",
                  borderRadius: 8,
                  height: 32,
                  padding: "0 8px",
                  fontSize: 12,
                }}
              >
                <option value="recent">Recent uploads</option>
                <option value="name_asc">Name A-Z</option>
                <option value="name_desc">Name Z-A</option>
              </select>
              <button
                type="button"
                onClick={() => void loadArtworkLibrary({ append: false, cursor: "" })}
                disabled={isLoadingArtwork}
                style={{
                  borderRadius: 8,
                  border: "1px solid #cbd5e1",
                  background: "#ffffff",
                  height: 32,
                  padding: "0 10px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: isLoadingArtwork ? "not-allowed" : "pointer",
                  opacity: isLoadingArtwork ? 0.6 : 1,
                }}
              >
                Apply
              </button>
            </InlineStack>
            {isLoadingArtwork ? (
              <Text as="p" tone="subdued">
                Loading artwork library...
              </Text>
            ) : null}
            {artworkLoadError ? (
              <InlineStack align="space-between" blockAlign="center">
                <Text as="p" tone="critical">
                  {artworkLoadError}
                </Text>
                <button
                  type="button"
                  onClick={() => void loadArtworkLibrary()}
                  style={{
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    height: 28,
                    padding: "0 10px",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: "pointer",
                  }}
                >
                  Retry
                </button>
              </InlineStack>
            ) : null}
            <Scrollable shadow style={{ maxHeight: 320 }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))",
                  gap: 10,
                  padding: 4,
                }}
              >
                {imageLibrary.map((image) => (
                  <button
                    key={image.id}
                    type="button"
                    onClick={async () => {
                      if (!canvasActions) return;
                      const proxiedUrl = `/app/api/artworks-image?url=${encodeURIComponent(image.url)}`;
                      await canvasActions.addImageFromUrl(proxiedUrl, {
                        libraryArtworkId: image.id,
                      });
                      setArtworkLibraryIdForPlacement(placement, image.id);
                      setIsImageModalOpen(false);
                    }}
                    style={{
                      border: "1px solid #d1d5db",
                      borderRadius: 10,
                      padding: 8,
                      cursor: "pointer",
                      background: "#ffffff",
                      textAlign: "left",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "center", marginBottom: 6 }}>
                      <Thumbnail source={image.url} alt={image.name} size="large" />
                    </div>
                    <Text as="p" variant="bodySm" truncate>
                      {image.name}
                    </Text>
                  </button>
                ))}
              </div>
            </Scrollable>
            {hasMoreArtwork ? (
              <InlineStack align="center">
                <button
                  type="button"
                  onClick={() => void loadArtworkLibrary({ append: true, cursor: artworkCursor })}
                  disabled={isLoadingArtwork}
                  style={{
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                    background: "#ffffff",
                    height: 32,
                    padding: "0 12px",
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: isLoadingArtwork ? "not-allowed" : "pointer",
                    opacity: isLoadingArtwork ? 0.6 : 1,
                  }}
                >
                  Load more
                </button>
              </InlineStack>
            ) : null}
            {imageLibrary.length === 0 ? (
              <Text as="p" tone="subdued">
                No images yet. Upload artwork to get started.
              </Text>
            ) : null}
          </BlockStack>
        </Modal.Section>
      </Modal>
      <Modal
        open={isPreviewModalOpen}
        onClose={() => setIsPreviewModalOpen(false)}
        title="Export preview"
        primaryAction={{
          content: "Close",
          onAction: () => setIsPreviewModalOpen(false),
        }}
      >
        <Modal.Section>
          <BlockStack gap="300">
            <Text as="p" tone="subdued">
              Previewing the colors selected with the round checkboxes for export.
            </Text>

            {isBuildingPreview ? (
              <Text as="p" tone="subdued">
                Generating preview...
              </Text>
            ) : null}

            {previewError ? (
              <div
                style={{
                  borderRadius: 10,
                  border: "1px solid #fecaca",
                  backgroundColor: "#fff1f2",
                  padding: 12,
                }}
              >
                <Text as="p" tone="critical">
                  {previewError}
                </Text>
              </div>
            ) : null}

            {previewData && !isBuildingPreview ? (() => {
              const activeEntry =
                previewData.placements.find(
                  (entry) => entry.placement === previewPlacement
                ) ?? previewData.placements[0];

              if (!activeEntry) return null;

              const activeMockupUrl = activeEntry.mockupsByColor[previewColor];

              return (
                <BlockStack gap="300">
                  {previewData.placements.length > 1 ? (
                    <div>
                      <Text as="p" fontWeight="semibold">
                        Placement
                      </Text>
                      <div
                        style={{
                          marginTop: 8,
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 8,
                        }}
                      >
                        {previewData.placements.map((entry) => {
                          const isActive = entry.placement === activeEntry.placement;
                          return (
                            <button
                              key={entry.placement}
                              type="button"
                              onClick={() => {
                                setPreviewPlacement(entry.placement);
                                if (!entry.mockupsByColor[previewColor]) {
                                  const firstColor = Object.entries(
                                    entry.mockupsByColor
                                  ).find(([, url]) => Boolean(url))?.[0];
                                  if (firstColor) setPreviewColor(firstColor);
                                }
                              }}
                              style={{
                                borderRadius: 999,
                                border: isActive
                                  ? "1px solid transparent"
                                  : "1px solid #cfd8e3",
                                height: 30,
                                padding: "0 12px",
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: "pointer",
                                background: isActive
                                  ? brandPrimaryButtonBg
                                  : "linear-gradient(180deg, #ffffff 0%, #f1f5f9 100%)",
                                color: isActive ? "#ffffff" : brandColors.text,
                                boxShadow: isActive
                                  ? brandPrimaryCtaShadow
                                  : "0 2px 6px rgba(22,22,31,0.08)",
                                transition: "all 150ms ease",
                              }}
                            >
                              {entry.placementTitle}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  {availableColors.some((color) =>
                    artworkColorsForPublish.includes(color.colorCode)
                  ) ? (
                    <div>
                      <Text as="p" fontWeight="semibold">
                        Selected colors
                      </Text>
                      <div style={{ marginTop: 8 }}>
                        <ColorSelector
                          colors={availableColors.filter((color) =>
                            artworkColorsForPublish.includes(color.colorCode)
                          )}
                          selectedColor={previewColor}
                          onChange={setPreviewColor}
                        />
                      </div>
                    </div>
                  ) : null}

                  {activeMockupUrl ? (
                    <div
                      style={{
                        borderRadius: 12,
                        border: "1px solid #e2e8f0",
                        background: "#ffffff",
                        padding: 12,
                        boxShadow: "0 4px 12px rgba(15,23,42,0.06)",
                      }}
                    >
                      <InlineStack align="space-between" blockAlign="center" gap="200">
                        <Text as="p" variant="bodySm" fontWeight="semibold">
                          {activeEntry.placementTitle} ·{" "}
                          {availableColors.find((c) => c.colorCode === previewColor)
                            ?.colorName ??
                            previewColor ??
                            "selected color"}
                        </Text>
                        <InlineStack gap="100" blockAlign="center">
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewZoom((z) =>
                                Math.max(PREVIEW_ZOOM_MIN, +(z - PREVIEW_ZOOM_STEP).toFixed(2))
                              )
                            }
                            disabled={previewZoom <= PREVIEW_ZOOM_MIN}
                            aria-label="Zoom out"
                            style={{
                              borderRadius: 8,
                              border: "1px solid #cbd5e1",
                              background: "#ffffff",
                              minWidth: 30,
                              height: 28,
                              padding: "0 8px",
                              fontSize: 14,
                              fontWeight: 700,
                              cursor: previewZoom <= PREVIEW_ZOOM_MIN ? "not-allowed" : "pointer",
                              opacity: previewZoom <= PREVIEW_ZOOM_MIN ? 0.55 : 1,
                            }}
                          >
                            −
                          </button>
                          <span
                            style={{
                              minWidth: 48,
                              textAlign: "center",
                              fontSize: 12,
                              fontWeight: 700,
                              color: brandColors.text,
                            }}
                          >
                            {Math.round(previewZoom * 100)}%
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewZoom((z) =>
                                Math.min(PREVIEW_ZOOM_MAX, +(z + PREVIEW_ZOOM_STEP).toFixed(2))
                              )
                            }
                            disabled={previewZoom >= PREVIEW_ZOOM_MAX}
                            aria-label="Zoom in"
                            style={{
                              borderRadius: 8,
                              border: "1px solid #cbd5e1",
                              background: "#ffffff",
                              minWidth: 30,
                              height: 28,
                              padding: "0 8px",
                              fontSize: 14,
                              fontWeight: 700,
                              cursor: previewZoom >= PREVIEW_ZOOM_MAX ? "not-allowed" : "pointer",
                              opacity: previewZoom >= PREVIEW_ZOOM_MAX ? 0.55 : 1,
                            }}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => setPreviewZoom(1)}
                            disabled={previewZoom === 1}
                            style={{
                              borderRadius: 8,
                              border: "1px solid #cbd5e1",
                              background: "#ffffff",
                              height: 28,
                              padding: "0 10px",
                              fontSize: 12,
                              fontWeight: 600,
                              cursor: previewZoom === 1 ? "not-allowed" : "pointer",
                              opacity: previewZoom === 1 ? 0.55 : 1,
                            }}
                          >
                            Reset
                          </button>
                        </InlineStack>
                      </InlineStack>
                      <div
                        style={{
                          marginTop: 8,
                          maxHeight: 460,
                          overflow: "auto",
                          background:
                            "repeating-conic-gradient(#f8fafc 0% 25%, #ffffff 0% 50%) 50% / 18px 18px",
                          borderRadius: 8,
                          padding: "12px 12px 20px",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "center",
                            alignItems: "flex-start",
                          }}
                        >
                          <img
                            src={activeMockupUrl}
                            alt={`${activeEntry.placementTitle} mockup preview`}
                            style={{
                              transform: `scale(${previewZoom})`,
                              transformOrigin: "top center",
                              transition: "transform 120ms ease",
                              maxWidth: "100%",
                              height: "auto",
                              objectFit: "contain",
                              borderRadius: 4,
                              display: "block",
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div
                      style={{
                        borderRadius: 10,
                        border: "1px solid #fde68a",
                        backgroundColor: "#fffbeb",
                        padding: 12,
                      }}
                    >
                      <Text as="p" tone="caution">
                        No mockup available for this color. Make sure a background image is configured for the print area.
                      </Text>
                    </div>
                  )}
                </BlockStack>
              );
            })() : null}
          </BlockStack>
        </Modal.Section>
      </Modal>
      <Modal
        open={isThemeEmbedSetupOpen}
        onClose={closeThemeEmbedSetup}
        title="Enable DTFTA in your theme"
        primaryAction={{
          content: "Open theme editor",
          url: themeEditorUrl,
          target: "_top",
        }}
        secondaryActions={[
          {
            content: "Not now",
            onAction: closeThemeEmbedSetup,
          },
        ]}
      >
        <Modal.Section>
          <BlockStack gap="300">
            <Text as="p">
              Before adding a product, enable the DTFTA cart interceptor in your published theme.
            </Text>
            <Text as="p" tone="subdued">
              In the theme editor, enable the DTFTA cart interceptor under App embeds and save. Then return here and click Add to Store again.
            </Text>
          </BlockStack>
        </Modal.Section>
      </Modal>
      <Modal
        open={isBillingSetupOpen}
        onClose={closeBillingSetup}
        title="Add a payment card to continue"
        primaryAction={{
          content: "Go to Wallet",
          onAction: () => navigate("/app/wallet"),
        }}
        secondaryActions={[
          {
            content: "Not now",
            onAction: closeBillingSetup,
          },
        ]}
      >
        <Modal.Section>
          <BlockStack gap="300">
            <Text as="p">
              Billing must be active before you can add a product to your store.
            </Text>
            <Text as="p" tone="subdued">
              Add a valid payment card in Wallet and make sure billing is active. Then return here and click Add to Store again.
            </Text>
          </BlockStack>
        </Modal.Section>
      </Modal>
      </Page>
    </PolarisAppProvider>
  );
}