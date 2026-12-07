import { expect, test } from '@playwright/test';
import { PLATFORM, site } from '../helpers';

test('a new shop signs up on the platform page and reaches its dashboard and website', async ({ page }) => {
  const subdomain = `e2e-new-${Date.now().toString(36)}`;
  const email = `owner@${subdomain}.test`;
  await page.goto(PLATFORM);
  await page.getByLabel('Store name').fill('E2E New Shop');
  await page.getByLabel('Web address').fill(subdomain);
  await page.getByLabel('Your name').fill('Sita Sharma');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('a-long-password-1');
  await page.getByLabel('Business type').selectOption('cafe');
  await page.getByRole('button', { name: 'Create my store' }).click();

  await expect(page.getByRole('heading', { name: 'Your store is ready' })).toBeVisible();
  await page.getByRole('link', { name: 'Go to my dashboard' }).click();
  await expect(page).toHaveURL(`${site(subdomain)}/admin/login?email=${encodeURIComponent(email)}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('a-long-password-1');
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByText('Active products')).toBeVisible();

  // The website is live, in the cafe's menu layout.
  await page.goto(site(subdomain));
  await expect(page.getByRole('link', { name: 'E2E New Shop' }).first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Menu' })).toBeVisible();
});
