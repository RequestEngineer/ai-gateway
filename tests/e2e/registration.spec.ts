import { test, expect } from "@playwright/test";
const password = "Browser-signup-password-123!";
async function letter(page: any, email: string, kind: string) {
  let url: string | undefined;
  await expect
    .poll(async () => {
      const response = await page.request.get(
        "http://127.0.0.1:4312/emails?email=" + encodeURIComponent(email),
      );
      const messages = await response.json();
      url = messages.findLast((m: any) => m.kind === kind)?.url;
      return Boolean(url);
    })
    .toBe(true);
  return url!;
}
test("signs up, confirms email, starts with zero funds and exposes account security controls", async ({
  page,
}) => {
  const email = `public-${Date.now()}@browser.test`;
  await page.goto("/");
  await page
    .getByRole("link", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Создать аккаунт", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Проверьте почту" }),
  ).toBeVisible();
  await page.goto(await letter(page, email, "verify"));
  await page.getByLabel("Пароль аккаунта").fill(password);
  await page
    .getByRole("button", { name: "Подтвердить email", exact: true })
    .click();
  await expect(page.getByTestId("available-balance")).toContainText("$0.00");
  await expect(
    page.getByText("Чтобы начать работу, пополните баланс"),
  ).toBeVisible();
  await page.getByRole("link", { name: "Аккаунт", exact: true }).click();
  await expect(page.getByText(email, { exact: true }).first()).toBeVisible();
  await page.getByLabel("Текущий пароль").fill(password);
  await page
    .getByLabel("Новый пароль", { exact: true })
    .fill("Changed-browser-password-123!");
  await page
    .getByRole("button", { name: "Сменить пароль", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Вход в кабинет" }),
  ).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("Changed-browser-password-123!");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await page.getByRole("link", { name: "Аккаунт", exact: true }).click();
  await page
    .getByRole("button", { name: "Выйти на всех устройствах", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Вход в кабинет" }),
  ).toBeVisible();
});
test("recovers an unverified signup from its email and shows public prices without authentication", async ({
  page,
}) => {
  const email = `recover-${Date.now()}@browser.test`;
  await page.goto("/register");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page
    .getByRole("button", { name: "Создать аккаунт", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Проверьте почту" }),
  ).toBeVisible();
  await page.goto("/forgot-password");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page
    .getByRole("button", { name: "Восстановить доступ", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Проверьте почту" }),
  ).toBeVisible();
  await page.goto(await letter(page, email, "reset"));
  await page
    .getByLabel("Новый пароль", { exact: true })
    .fill("Recovered-browser-password-123!");
  await page
    .getByRole("button", { name: "Сохранить пароль", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Вход в кабинет" }),
  ).toBeVisible();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page
    .getByLabel("Пароль", { exact: true })
    .fill("Recovered-browser-password-123!");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByTestId("available-balance")).toContainText("$0.00");
  await page.getByRole("button", { name: "Выйти", exact: true }).click();
  await page.goto("/catalog");
  await expect(
    page.getByRole("heading", { name: "Модели и цены" }),
  ).toBeVisible();
  await expect(page.getByText("Coding main", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/register");
  await page.screenshot({
    path: ".local/preview-registration-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
});
