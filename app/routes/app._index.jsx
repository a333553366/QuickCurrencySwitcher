import { useState, useEffect } from "react";
import {
  useLoaderData,
  useActionData,
  useSubmit,
  useNavigation,
} from "react-router";
import {
  Page,
  Card,
  BlockStack,
  InlineStack,
  Text,
  TextField,
  Select,
  Checkbox,
  Banner,
  Divider,
  Box,
  Badge,
  Thumbnail,
} from "@shopify/polaris";
import { authenticate } from "../shopify.server";

const ALL_CURRENCIES = [
  { code: "USD", label: "USD ($) - US Dollar", flag: "🇺🇸", symbol: "$", decimals: 2 },
  { code: "EUR", label: "EUR (€) - Euro", flag: "🇪🇺", symbol: "€", decimals: 2 },
  { code: "GBP", label: "GBP (£) - British Pound", flag: "🇬🇧", symbol: "£", decimals: 2 },
  { code: "CAD", label: "CAD (CA$) - Canadian Dollar", flag: "🇨🇦", symbol: "CA$", decimals: 2 },
  { code: "AUD", label: "AUD (A$) - Australian Dollar", flag: "🇦🇺", symbol: "A$", decimals: 2 },
  { code: "JPY", label: "JPY (¥) - Japanese Yen", flag: "🇯🇵", symbol: "¥", decimals: 0 },
  { code: "CNY", label: "CNY (¥) - Chinese Yuan", flag: "🇨🇳", symbol: "¥", decimals: 2 },
  { code: "NZD", label: "NZD (NZ$) - New Zealand Dollar", flag: "🇳🇿", symbol: "NZ$", decimals: 2 },
  { code: "SGD", label: "SGD (S$) - Singapore Dollar", flag: "🇸🇬", symbol: "S$", decimals: 2 },
  { code: "HKD", label: "HKD (HK$) - Hong Kong Dollar", flag: "🇭🇰", symbol: "HK$", decimals: 2 },
];

const DEFAULT_SETTINGS = {
  enabled: true,
  currencies: ["USD", "EUR", "GBP", "CAD", "AUD"],
  autoDetect: true,
  rounding: "none",
  position: "bottom-right",
  showFlags: true,
  bgColor: "#111111",
  textColor: "#ffffff",
  showCartNotice: true,
  cartNoticeText: "Checkout will be processed in {currency}.",
};

// ================= 后端：读取店铺配置 + 拉取真实商品 + 拉取参考汇率 =================
export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  const res = await admin.graphql(`#graphql
    query GetCurrencySettingsAndProducts {
      shop {
        id
        currencyCode
        metafield(namespace: "quick_currency", key: "settings") {
          value
        }
      }
      products(first: 5) {
        edges {
          node {
            id
            title
            featuredImage {
              url
            }
            priceRangeV2 {
              minVariantPrice {
                amount
                currencyCode
              }
            }
          }
        }
      }
    }
  `);

  const json = await res.json();
  const shop = json?.data?.shop;
  const baseCurrency = shop?.currencyCode || "USD";

  let saved = {};
  if (shop?.metafield?.value) {
    try {
      saved = JSON.parse(shop.metafield.value);
    } catch {
      saved = {};
    }
  }

  const products = (json?.data?.products?.edges || []).map(({ node }) => ({
    id: node.id,
    title: node.title,
    image: node.featuredImage?.url || "",
    price: parseFloat(node.priceRangeV2?.minVariantPrice?.amount || "0"),
    currencyCode: node.priceRangeV2?.minVariantPrice?.currencyCode || baseCurrency,
  }));

  // 后端顺便拉一份实时汇率用于后台预览
  let rates = {};
  try {
    const rateRes = await fetch(`https://open.er-api.com/v6/latest/${baseCurrency}`);
    const rateJson = await rateRes.json();
    if (rateJson?.rates) rates = rateJson.rates;
  } catch (e) {
    console.warn("Failed to fetch preview rates:", e);
  }

  return {
    shopId: shop?.id || "",
    baseCurrency,
    settings: { ...DEFAULT_SETTINGS, ...saved },
    products,
    rates,
  };
};

// ================= 后端：保存配置到 Shop Metafield =================
export const action = async ({ request }) => {
  const { admin } = await authenticate.admin(request);

  try {
    const formData = await request.formData();
    const shopId = formData.get("shopId");
    const settingsJson = formData.get("settings");

    const res = await admin.graphql(
      `#graphql
      mutation SaveCurrencySettings($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) {
          metafields {
            id
          }
          userErrors {
            field
            message
          }
        }
      }`,
      {
        variables: {
          metafields: [
            {
              ownerId: shopId,
              namespace: "quick_currency",
              key: "settings",
              type: "json",
              value: settingsJson,
            },
          ],
        },
      }
    );

    const data = await res.json();
    const errors = data?.data?.metafieldsSet?.userErrors || [];
    if (errors.length > 0) {
      return { ok: false, error: errors[0].message };
    }

    return { ok: true };
  } catch (err) {
    console.error("Save settings failed:", err);
    return { ok: false, error: "Failed to save settings. Please try again." };
  }
};

// ================= 前端：后台配置与实时预览界面 =================
export default function CurrencySwitcherAdmin() {
  const { shopId, baseCurrency, settings: initial, products, rates } = useLoaderData();
  const actionData = useActionData();
  const submit = useSubmit();
  const navigation = useNavigation();

  const isSaving = navigation.state === "submitting";
  const [form, setForm] = useState(initial);
  const [showBanner, setShowBanner] = useState(false);
  const [previewCurrency, setPreviewCurrency] = useState(
    initial.currencies.find((c) => c !== baseCurrency) || baseCurrency
  );

  useEffect(() => {
    if (actionData) setShowBanner(true);
  }, [actionData]);

  const toggleCurrency = (code, checked) => {
    setForm((prev) => {
      const next = checked
        ? Array.from(new Set([...prev.currencies, code]))
        : prev.currencies.filter((c) => c !== code);
      return { ...prev, currencies: next.length > 0 ? next : [baseCurrency] };
    });
  };

  const handleSave = () => {
    setShowBanner(false);
    submit(
      {
        shopId,
        settings: JSON.stringify(form),
      },
      { method: "post" }
    );
  };

  const formatPreviewPrice = (origAmount, targetCode) => {
    const meta = ALL_CURRENCIES.find((c) => c.code === targetCode) || {
      symbol: targetCode + " ",
      decimals: 2,
    };
    const rate = targetCode === baseCurrency ? 1 : (rates[targetCode] || 1);
    let val = origAmount * rate;

    if (targetCode !== baseCurrency && meta.decimals > 0) {
      if (form.rounding === "99") val = Math.floor(val) + 0.99;
      else if (form.rounding === "95") val = Math.floor(val) + 0.95;
      else if (form.rounding === "ceil") val = Math.ceil(val);
    } else if (meta.decimals === 0) {
      val = Math.round(val);
    }

    return `${meta.symbol}${val.toFixed(meta.decimals)}`;
  };

  return (
    <Page
      title="Quick Currency Switcher"
      subtitle={`Store base currency: ${baseCurrency}`}
      primaryAction={{
        content: isSaving ? "Saving..." : "Save Settings",
        onAction: handleSave,
        loading: isSaving,
      }}
    >
      <BlockStack gap="400">
        {showBanner && actionData && (
          <Banner
            title={
              actionData.ok
                ? "Settings saved! Changes are live on your storefront."
                : actionData.error
            }
            tone={actionData.ok ? "success" : "critical"}
            onDismiss={() => setShowBanner(false)}
          />
        )}

        <Banner tone="info" title="Enable in Theme Editor">
          <p>
            After saving, go to <strong>Online Store → Themes → Customize → App embeds</strong> and turn on{" "}
            <strong>Quick Currency Switcher</strong>.
          </p>
        </Banner>

        {/* 1. 基础开关与取整规则 */}
        <Card>
          <BlockStack gap="400">
            <InlineStack align="space-between" blockAlign="center">
              <Text as="h2" variant="headingMd">
                General Settings
              </Text>
              <Badge tone={form.enabled ? "success" : "subdued"}>
                {form.enabled ? "Active" : "Paused"}
              </Badge>
            </InlineStack>

            <Checkbox
              label="Enable currency switcher widget on storefront"
              checked={form.enabled}
              onChange={(val) => setForm((p) => ({ ...p, enabled: val }))}
            />

            <Checkbox
              label="Auto-switch currency based on visitor location (IP Geolocation)"
              checked={form.autoDetect}
              onChange={(val) => setForm((p) => ({ ...p, autoDetect: val }))}
            />

            <Box maxWidth="320px">
              <Select
                label="Price rounding rule"
                options={[
                  { label: "Exact exchange rate (No rounding)", value: "none" },
                  { label: "End with .99 (e.g. €19.99)", value: "99" },
                  { label: "End with .95 (e.g. €19.95)", value: "95" },
                  { label: "Round up to whole number (e.g. €20.00)", value: "ceil" },
                ]}
                value={form.rounding}
                onChange={(val) => setForm((p) => ({ ...p, rounding: val }))}
              />
            </Box>
          </BlockStack>
        </Card>

        {/* 2. 支持的货币列表 */}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Supported Currencies ({form.currencies.length} selected)
            </Text>
            <InlineStack gap="400" wrap>
              {ALL_CURRENCIES.map((c) => (
                <Box key={c.code} minWidth="220px">
                  <Checkbox
                    label={`${c.flag} ${c.label}`}
                    checked={form.currencies.includes(c.code)}
                    onChange={(checked) => toggleCurrency(c.code, checked)}
                  />
                </Box>
              ))}
            </InlineStack>
          </BlockStack>
        </Card>

        {/* 3. 外观与购物车提示 */}
        <Card>
          <BlockStack gap="400">
            <Text as="h2" variant="headingMd">
              Appearance &amp; Cart Notice
            </Text>

            <InlineStack gap="400" wrap>
              <Box minWidth="220px">
                <Select
                  label="Widget position"
                  options={[
                    { label: "Bottom Right", value: "bottom-right" },
                    { label: "Bottom Left", value: "bottom-left" },
                  ]}
                  value={form.position}
                  onChange={(val) => setForm((p) => ({ ...p, position: val }))}
                />
              </Box>
              <Box minWidth="160px">
                <TextField
                  label="Background color"
                  value={form.bgColor}
                  onChange={(val) => setForm((p) => ({ ...p, bgColor: val }))}
                  autoComplete="off"
                />
              </Box>
              <Box minWidth="160px">
                <TextField
                  label="Text color"
                  value={form.textColor}
                  onChange={(val) => setForm((p) => ({ ...p, textColor: val }))}
                  autoComplete="off"
                />
              </Box>
            </InlineStack>

            <Checkbox
              label="Show country flags in switcher"
              checked={form.showFlags}
              onChange={(val) => setForm((p) => ({ ...p, showFlags: val }))}
            />

            <Divider />

            <Checkbox
              label="Show checkout currency notice when visitor uses a converted currency"
              checked={form.showCartNotice}
              onChange={(val) => setForm((p) => ({ ...p, showCartNotice: val }))}
            />

            {form.showCartNotice && (
              <TextField
                label="Checkout notice text (use {currency} as placeholder)"
                value={form.cartNoticeText}
                onChange={(val) =>
                  setForm((p) => ({ ...p, cartNoticeText: val }))
                }
                autoComplete="off"
              />
            )}
          </BlockStack>
        </Card>

        {/* 4. 真实商品实时汇率预览 */}
        <Card>
          <BlockStack gap="400">
            <InlineStack align="space-between" blockAlign="center" wrap>
              <Text as="h2" variant="headingMd">
                Live Store Product Price Preview
              </Text>
              <Box minWidth="180px">
                <Select
                  label="Preview currency"
                  labelHidden
                  options={form.currencies.map((code) => ({
                    label: `Preview in ${code}`,
                    value: code,
                  }))}
                  value={
                    form.currencies.includes(previewCurrency)
                      ? previewCurrency
                      : form.currencies[0]
                  }
                  onChange={setPreviewCurrency}
                />
              </Box>
            </InlineStack>

            {products.length === 0 ? (
              <Text as="p" tone="subdued">
                No products found in your store yet. Add products to preview converted prices.
              </Text>
            ) : (
              <BlockStack gap="300">
                {products.map((prod, idx) => (
                  <BlockStack key={prod.id} gap="300">
                    {idx > 0 && <Divider />}
                    <InlineStack align="space-between" blockAlign="center" gap="300">
                      <InlineStack blockAlign="center" gap="300">
                        <Thumbnail
                          source={
                            prod.image ||
                            "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_large.png"
                          }
                          alt={prod.title}
                          size="small"
                        />
                        <Text as="span" variant="bodyMd" fontWeight="medium">
                          {prod.title}
                        </Text>
                      </InlineStack>
                      <InlineStack gap="200" blockAlign="center">
                        <Text as="span" tone="subdued">
                          {prod.currencyCode} {prod.price.toFixed(2)}
                        </Text>
                        <Text as="span" tone="subdued">
                          →
                        </Text>
                        <Badge tone="info">
                          {formatPreviewPrice(
                            prod.price,
                            form.currencies.includes(previewCurrency)
                              ? previewCurrency
                              : form.currencies[0]
                          )}
                        </Badge>
                      </InlineStack>
                    </InlineStack>
                  </BlockStack>
                ))}
              </BlockStack>
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
