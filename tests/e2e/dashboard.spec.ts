import { test, expect, type Page } from "@playwright/test";
async function login(page: Page) {
  await page.goto("/");
  await page.getByLabel("Email").fill("owner@example.test");
  await page.getByLabel("Пароль", { exact: true }).fill("Owner-password-123!");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Обзор", exact: true }),
  ).toBeVisible();
}
test("creates and revokes a key without showing its secret again", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "API-ключи", exact: true }).click();
  await page.getByRole("button", { name: "Создать ключ", exact: true }).click();
  await page.getByLabel("Название ключа").fill("Browser test key");
  await page
    .getByRole("button", { name: "Выпустить ключ", exact: true })
    .click();
  const key = await page
    .getByRole("textbox", { name: "Новый API-ключ", exact: true })
    .inputValue();
  expect(key).toMatch(/^sk-gw-/);
  await page.getByRole("button", { name: "Я сохранил ключ" }).click();
  await page.reload();
  await expect(page.getByText("Browser test key")).toBeVisible();
  expect(await page.locator("body").textContent()).not.toContain(key);
  await expect(
    page.getByRole("textbox", { name: "Новый API-ключ", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Отозвать Browser test key" }).click();
  await page.getByRole("button", { name: "Подтвердить отзыв" }).click();
  await expect(
    page.getByRole("button", { name: "Отозвать Browser test key" }),
  ).toBeDisabled();
  const response = await page.request.get("/v1/models", {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(response.status()).toBe(401);
});
test("creates a customer and applies a visible idempotent credit", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "Клиенты", exact: true }).click();
  await page.getByRole("button", { name: "Добавить клиента" }).click();
  const name = `Клиент ${Date.now()}`,
    email = `customer-${Date.now()}@example.test`;
  await page.getByLabel("Имя клиента").fill(name);
  await page.getByLabel("Email клиента").fill(email);
  await page.getByRole("button", { name: "Создать аккаунт" }).click();
  await expect(page.getByLabel("Ссылка активации")).toBeVisible();
  const activation = await page.getByLabel("Ссылка активации").inputValue();
  await page.getByRole("button", { name: "Готово", exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: email });
  await row.getByRole("button", { name: "Пополнить", exact: true }).click();
  await page.getByLabel("Сумма, USD").fill("2.50");
  await page.getByRole("button", { name: "Зачислить средства" }).click();
  await expect(row).toContainText("$2.50");
  const customer = await page.context().browser()!.newContext();
  const clientPage = await customer.newPage();
  await clientPage.goto(activation);
  await clientPage.getByLabel("Новый пароль").fill("Customer-password-123!");
  await clientPage
    .getByRole("button", { name: "Активировать аккаунт" })
    .click();
  await clientPage.getByLabel("Email").fill(email);
  await clientPage
    .getByLabel("Пароль", { exact: true })
    .fill("Customer-password-123!");
  await clientPage.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(clientPage.getByTestId("available-balance")).toContainText(
    "$2.50",
  );
  expect((await clientPage.request.get("/api/admin/customers")).status()).toBe(
    403,
  );
  await customer.close();
});
test("generates an image and serves it from the gateway origin", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "Генерации", exact: true }).click();
  await page.getByLabel("Промпт").fill("A landscape from browser tests");
  await page
    .getByRole("button", { name: "Создать генерацию", exact: true })
    .click();
  await expect(page.getByText("Готово", { exact: true }).first()).toBeVisible({
    timeout: 15000,
  });
  const image = page.getByRole("img", { name: "Результат генерации" }).first();
  await expect(image).toBeVisible();
  expect(await image.getAttribute("src")).toMatch(
    /^http:\/\/127\.0\.0\.1:4310\/media\/assets\//,
  );
});
test("mobile navigation keeps keys and owner controls usable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "API-ключи", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "API-ключи", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: ".local/preview-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
});
test("browser-delivered code does not disclose wholesale provider names", async ({
  page,
}) => {
  const response = await page.request.get("/src/pages/admin.tsx");
  expect(response.ok()).toBe(true);
  expect(/atmorouter|kie\.ai|["']KIE["']/i.test(await response.text())).toBe(
    false,
  );
  await login(page);
  await page.screenshot({
    path: ".local/preview-dashboard.png",
    fullPage: true,
  });
});
