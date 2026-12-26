import { test, expect, closeElectronApp } from '../../../playwright';
import {
  buildCommonLocators,
  createCollection,
  createFolder,
  createRequest,
  expandFolder,
  expandTimelineEntry,
  openFolderRequest,
  renameCollectionItem,
  selectResponsePaneTab,
  sendRequest
} from '../../../pages';
import { seedCollectionHeaders } from '../../../pages/request/headers';
import { waitForReadyPage } from '../../../utils';

const COLLECTION_NAME = 'Payments API';
const REQUEST_NAME = 'ping';

test.describe('Timeline after a restart', () => {
  test('keeps the timeline of a request in a folder renamed in the app, with its credentials masked', async ({ launchElectronApp, createTmpDir }) => {
    test.setTimeout(120_000);
    const userDataPath = await createTmpDir('timeline-restart-userdata');
    const collectionLocation = await createTmpDir('timeline-restart-collection');

    let app = await launchElectronApp({ userDataPath });
    try {
      const page = await waitForReadyPage(app);
      const { timeline } = buildCommonLocators(page);

      await test.step('Send a request with an Authorization header', async () => {
        await createCollection(page, COLLECTION_NAME, collectionLocation);
        await createFolder(page, 'charges', COLLECTION_NAME);
        await seedCollectionHeaders(page, COLLECTION_NAME, 'Authorization: Bearer s3cret');
        await createRequest(page, REQUEST_NAME, 'charges', { inFolder: true, url: 'http://localhost:8081/ping' });
        await openFolderRequest(page, COLLECTION_NAME, 'charges', REQUEST_NAME);
        await sendRequest(page, 200);
      });

      await test.step('The session that sent it shows the header as it was sent', async () => {
        await selectResponsePaneTab(page, 'Timeline');
        await expect(timeline.entries()).toHaveCount(1);
        await expandTimelineEntry(page, timeline.entries().first());
        await expect(timeline.headerValue(timeline.entries().first(), 'Authorization')).toHaveText('Bearer s3cret');
      });

      await renameCollectionItem(page, 'charges', 'refunds', { type: 'folder' });
      await closeElectronApp(app);

      app = await launchElectronApp({ userDataPath });
      const restartedPage = await waitForReadyPage(app);
      const { sidebar, timeline: restartedTimeline } = buildCommonLocators(restartedPage);

      await test.step('The request in the renamed folder still lists the entry, with the header masked', async () => {
        if (!(await sidebar.folder('refunds').isVisible())) {
          await sidebar.collection(COLLECTION_NAME).click();
        }
        await expandFolder(restartedPage, 'refunds');
        await sidebar.folderRequest('refunds', REQUEST_NAME).click();
        await selectResponsePaneTab(restartedPage, 'Timeline');

        const entry = restartedTimeline.entries().first();
        await expect(restartedTimeline.entries()).toHaveCount(1);
        await expect(restartedTimeline.entryStatus(entry)).toContainText('200');
        await expandTimelineEntry(restartedPage, entry);
        await expect(restartedTimeline.headerValue(entry, 'Authorization')).toHaveText('<redacted>');
      });

      await test.step('A new send is added to the kept timeline', async () => {
        await sendRequest(restartedPage, 200);
        await expect(restartedTimeline.entries()).toHaveCount(2);
      });
    } finally {
      await closeElectronApp(app);
    }
  });
});
