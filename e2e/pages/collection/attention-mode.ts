import { test, expect, Page } from '../../playwright';
import { buildCollectionHeaderLocators } from './header';

export const buildAttentionModeLocators = (page: Page) => {
  const modal = page.getByTestId('attention-confirm-modal');
  return {
    modal: () => modal,
    reason: () => modal.getByTestId('attention-confirm-reason'),
    url: () => modal.getByTestId('attention-confirm-url'),
    headers: () => modal.getByTestId('attention-confirm-headers'),
    body: () => modal.getByTestId('attention-confirm-body'),
    input: () => modal.getByTestId('attention-confirm-input'),
    sendButton: () => modal.getByRole('button', { name: 'Send', exact: true }),
    refuseButton: () => modal.getByRole('button', { name: 'Don\'t send' }),
    collectionToggle: () => page.getByTestId('attention-mode-toggle'),
    sandboxIndicator: () => buildCollectionHeaderLocators(page).sandboxModeSelector().getByTestId('attention-mode-indicator'),
    environmentIndicator: () => page.getByTestId('env-selector-attention-indicator'),
    environmentToggle: () => page.getByTestId('env-attention-mode-toggle')
  };
};

/** Turn on Attention Mode for the collection whose header is showing. */
export const enableCollectionAttentionMode = async (page: Page) => {
  await test.step('Turn on Attention Mode for the collection', async () => {
    const attention = buildAttentionModeLocators(page);
    await buildCollectionHeaderLocators(page).sandboxModeSelector().click();
    await attention.collectionToggle().click();
    await expect(attention.collectionToggle()).toBeChecked();
    await expect(attention.sandboxIndicator()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(attention.collectionToggle()).toBeHidden();
  });
};

/** Mark the environment open in the environment settings tab for Attention Mode. */
export const enableEnvironmentAttentionMode = async (page: Page) => {
  await test.step('Turn on Attention Mode for the open environment', async () => {
    const toggle = buildAttentionModeLocators(page).environmentToggle();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
  });
};

/** Type the confirmation word for the request whose URL contains the given text, and send it. */
export const confirmRequest = async (page: Page, url: string) => {
  await test.step(`Confirm the request to ${url}`, async () => {
    const attention = buildAttentionModeLocators(page);
    await expect(attention.url()).toContainText(url);
    await attention.input().fill('confirmar');
    await attention.sendButton().click();
  });
};

/** Refuse the request whose URL contains the given text. */
export const refuseRequest = async (page: Page, url: string) => {
  await test.step(`Refuse the request to ${url}`, async () => {
    const attention = buildAttentionModeLocators(page);
    await expect(attention.url()).toContainText(url);
    await attention.refuseButton().click();
  });
};
