import * as fs from 'fs';
import * as path from 'path';
import { test, expect, closeElectronApp } from '../../playwright';
import { buildCommonLocators, buildRunnerLocators, openRequest, openRunnerTab } from '../../pages';
import { buildRequestSendLocators } from '../../pages/request/send';
import { openEnvironmentConfigTab, selectEnvironment } from '../../pages/environment/selector';
import { copyEnvironment, openEnvironmentInSettings, renameEnvironment, saveEnvironment } from '../../pages/environment/settings';
import { addEnvironmentVariable } from '../../pages/environment/variables';
import {
  buildAttentionModeLocators,
  confirmRequest,
  enableCollectionAttentionMode,
  enableEnvironmentAttentionMode,
  refuseRequest
} from '../../pages/collection/attention-mode';
import { waitForReadyPage } from '../../utils/app';

const COLLECTION = 'attention-mode';
const ATTENTION_MODE_VARIABLE = '__bruno_attention_mode';
const NOT_CONFIRMED = 'it was not confirmed (Attention Mode)';
const initUserDataPath = path.join(__dirname, 'init-user-data');

test.describe('Attention Mode', () => {
  test('sends a request only after "confirmar" is typed', async ({ launchElectronApp, collectionFixturePath }) => {
    const app = await launchElectronApp({ initUserDataPath, templateVars: { collectionPath: collectionFixturePath! } });
    const page = await waitForReadyPage(app);
    const attention = buildAttentionModeLocators(page);
    const { response } = buildCommonLocators(page);
    const send = buildRequestSendLocators(page).sendButton();

    await test.step('Open a request with an environment and turn the mode on', async () => {
      await openRequest(page, COLLECTION, 'create-order');
      await selectEnvironment(page, 'local');
      await enableCollectionAttentionMode(page);
    });

    await test.step('The dialog shows the resolved request and stays locked for any other word', async () => {
      await send.click();
      await expect(attention.url()).toHaveText('POST http://localhost:8081/api/echo/json');
      await expect(attention.headers()).toContainText('x-trace: local-trace');
      await expect(attention.headers()).toContainText('Authorization: Bearer local-token');
      await expect(attention.body()).toContainText('"trace": "local-trace"');
      await expect(attention.reason()).toContainText('this collection');

      await attention.input().fill('Confirmar');
      await expect(attention.sendButton()).toBeDisabled();
    });

    await test.step('Refusing sends nothing and ends the request', async () => {
      await refuseRequest(page, '/api/echo/json');
      await expect(page.getByText(NOT_CONFIRMED).first()).toBeVisible();
      await expect(send).toBeVisible();
      await expect(response.statusCode()).toBeHidden();
    });

    await test.step('Confirming sends it', async () => {
      await send.click();
      await confirmRequest(page, '/api/echo/json');
      await expect(response.statusCode()).toContainText('200');
    });

    await closeElectronApp(app);
  });

  test('refusing one request of a run skips only that one', async ({ launchElectronApp, collectionFixturePath }) => {
    const app = await launchElectronApp({ initUserDataPath, templateVars: { collectionPath: collectionFixturePath! } });
    const page = await waitForReadyPage(app);
    const runner = buildRunnerLocators(page);

    await openRequest(page, COLLECTION, 'ping');
    await selectEnvironment(page, 'local');
    await enableCollectionAttentionMode(page);

    await openRunnerTab(page, COLLECTION);
    await runner.runCollectionButton().click();
    await refuseRequest(page, '/api/echo/json');
    await confirmRequest(page, '/ping');

    await expect(runner.runAgainButton()).toBeVisible();
    await expect(runner.allCount()).toHaveText('2');
    await expect(runner.skippedCount()).toHaveText('1');
    await expect(runner.passedCount()).toHaveText('1');

    await closeElectronApp(app);
  });

  test('a marked environment turns the mode on while it is active', async ({
    launchElectronApp,
    collectionFixturePath,
    createTmpDir
  }) => {
    const userDataPath = await createTmpDir('attention-mode-userdata');
    const app = await launchElectronApp({
      initUserDataPath,
      userDataPath,
      templateVars: { collectionPath: collectionFixturePath! }
    });
    const page = await waitForReadyPage(app);
    const attention = buildAttentionModeLocators(page);
    const { response, environment } = buildCommonLocators(page);

    await test.step('Mark production and see why the mode is on', async () => {
      await openRequest(page, COLLECTION, 'ping', { persist: true });
      await selectEnvironment(page, 'production');
      await expect(attention.environmentIndicator()).toBeHidden();

      await openEnvironmentConfigTab(page);
      await openEnvironmentInSettings(page, 'production');
      await enableEnvironmentAttentionMode(page);
      await expect(attention.environmentIndicator()).toBeVisible();
      await expect(attention.sandboxIndicator()).toBeVisible();
    });

    await test.step('The mark is saved in the file, and saving the variables, which do not list it, keeps it', async () => {
      const environmentPath = path.join(collectionFixturePath!, 'environments', 'production.bru');
      const readEnvironmentFile = () => fs.promises.readFile(environmentPath, 'utf8');
      await expect.poll(readEnvironmentFile).toContain(`~${ATTENTION_MODE_VARIABLE}: true`);
      await expect(environment.varRow('host')).toBeVisible();
      await expect(environment.varRow(ATTENTION_MODE_VARIABLE)).toHaveCount(0);

      await addEnvironmentVariable(page, { name: 'region', value: 'eu' });
      await saveEnvironment(page);
      await expect.poll(readEnvironmentFile).toContain('region: eu');
      expect(await readEnvironmentFile()).toContain(`~${ATTENTION_MODE_VARIABLE}: true`);
      await expect(attention.environmentToggle()).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('A copy starts marked and a rename keeps the mark', async () => {
      await copyEnvironment(page, 'production-eu');
      await openEnvironmentInSettings(page, 'production-eu');
      await expect(attention.environmentToggle()).toHaveAttribute('aria-checked', 'true');

      await openEnvironmentInSettings(page, 'production');
      await renameEnvironment(page, 'live');
      await expect(attention.environmentToggle()).toHaveAttribute('aria-checked', 'true');
    });

    await test.step('Requests ask while it is active', async () => {
      await selectEnvironment(page, 'live');
      await openRequest(page, COLLECTION, 'ping');
      await buildRequestSendLocators(page).sendButton().click();
      await expect(attention.reason()).toContainText('the environment "live"');
      await confirmRequest(page, '/ping');
      await expect(response.statusCode()).toContainText('200');
    });

    await closeElectronApp(app);

    const restartedApp = await launchElectronApp({ userDataPath });
    const restartedPage = await waitForReadyPage(restartedApp);
    const restarted = buildAttentionModeLocators(restartedPage);
    const restartedSend = buildRequestSendLocators(restartedPage).sendButton();
    const { response: restartedResponse } = buildCommonLocators(restartedPage);

    await test.step('The mark survives a restart', async () => {
      await openRequest(restartedPage, COLLECTION, 'ping');
      await selectEnvironment(restartedPage, 'live');
      await expect(restarted.environmentIndicator()).toBeVisible();
      await restartedSend.click();
      await refuseRequest(restartedPage, '/ping');
      await expect(restartedPage.getByText(NOT_CONFIRMED).first()).toBeVisible();
    });

    await test.step('Another environment sends without asking', async () => {
      await selectEnvironment(restartedPage, 'local');
      await expect(restarted.sandboxIndicator()).toBeHidden();
      await restartedSend.click();
      await expect(restartedResponse.statusCode()).toContainText('200');
      await expect(restarted.modal()).toBeHidden();
    });

    await closeElectronApp(restartedApp);
  });
});
