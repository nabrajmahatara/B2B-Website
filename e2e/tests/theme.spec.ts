import { expect, test } from '@playwright/test';
import { ownerLogin, site, state } from '../helpers';

test('the owner edits the theme headline, saves it, and the website shows it', async ({ page }) => {
  const { shop } = state();
  const headline = `Fresh for the festival ${Date.now().toString(36)}`;
  await ownerLogin(page, shop);
  await page.goto(`${site(shop.subdomain)}/admin/themes`);
  await page.getByLabel('Headline').fill(headline);
  // The live preview follows each keystroke.
  await expect(page.getByText('Live preview').locator('..').getByText(headline)).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Theme saved')).toBeVisible();

  await page.goto(site(shop.subdomain));
  await expect(page.getByRole('heading', { name: headline })).toBeVisible();
});
