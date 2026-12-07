import { expect, test } from '@playwright/test';
import { ADMIN, ADMIN_SITE, site, state } from '../helpers';

test('the platform admin suspends a store (its website goes offline) and reactivates it', async ({ page }) => {
  const { held } = state();
  await page.goto(`${ADMIN_SITE}/login`);
  await page.getByLabel('Email').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('navigation', { name: 'Admin' })).toBeVisible();

  await page.goto(`${ADMIN_SITE}/stores`);
  await page.getByPlaceholder('Name or subdomain').fill(held.subdomain);
  await page.getByPlaceholder('Name or subdomain').press('Enter');
  // Earlier runs left stores with the same name: pick this run's by its unique subdomain.
  await page.getByRole('row', { name: held.subdomain }).getByRole('link', { name: held.name }).click();

  page.once('dialog', (d) => d.accept('E2E check'));
  await page.getByRole('button', { name: 'Suspend' }).click();
  await expect(page.getByRole('button', { name: 'Reactivate' })).toBeVisible();

  const visitor = await page.context().newPage();
  await visitor.goto(site(held.subdomain));
  await expect(visitor.getByText('This store is temporarily unavailable')).toBeVisible();

  await page.getByRole('button', { name: 'Reactivate' }).click();
  await expect(page.getByRole('button', { name: 'Suspend' })).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole('link', { name: held.name }).first()).toBeVisible();
});
