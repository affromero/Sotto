import { expect, test } from '@playwright/test';

test('an owner enrolls and uses a household passkey, then removes it', async ({
  page,
  baseURL,
}) => {
  test.skip(
    !baseURL || new URL(baseURL).hostname !== 'localhost',
    'Run with SOTTO_TEST_PASSKEYS=1 for the canonical localhost WebAuthn origin.'
  );
  const browser = await page.context().newCDPSession(page);
  await browser.send('WebAuthn.enable');
  const { authenticatorId } = await browser.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  try {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/access');
    await page.getByLabel(/password/i).fill('browser test household password');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const withoutPasskey = page.getByRole('button', { name: 'Continue without a passkey' });
    await expect(withoutPasskey).toBeInViewport({ ratio: 1 });
    await expect(page.getByText(/Enter the shared password/i)).toHaveCount(0);
    await withoutPasskey.click();
    await page.getByRole('button', { name: 'Switch to Browser learner' }).click();
    await expect(page).toHaveURL(/\/(dashboard|learn|welcome)$/);

    await page.goto('/access/security');
    const passkeys = page.getByRole('region', { name: 'Passkeys' });
    await passkeys
      .locator('summary')
      .filter({ hasText: /^Save a passkey$/ })
      .click();
    await passkeys.getByLabel('Current password').fill('browser test household password');
    await passkeys.getByRole('button', { name: 'Save a passkey', exact: true }).click();
    await expect(page).toHaveURL(/\/profiles$/);
    expect(
      (await browser.send('WebAuthn.getCredentials', { authenticatorId })).credentials
    ).toHaveLength(1);

    await page.context().clearCookies();
    await page.goto('/access');
    await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(page).toHaveURL(/\/profiles$/);
    await page.getByRole('button', { name: 'Switch to Browser learner' }).click();
    await expect(page).toHaveURL(/\/(dashboard|learn|welcome)$/);

    await page.goto('/access/security');
    const saved = passkeys.getByRole('listitem').filter({ hasText: 'This device' });
    await saved.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(saved).toHaveCount(0);
    await page.context().clearCookies();
    const capabilities = page.waitForResponse((response) =>
      response.url().endsWith('/api/v1/access/capabilities')
    );
    await page.goto('/access');
    expect(await (await capabilities).json()).toMatchObject({ householdPasskeys: false });
    await expect(page.getByRole('button', { name: 'Sign in with a passkey' })).toHaveCount(0);
  } finally {
    await browser.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await browser.detach();
  }
});
