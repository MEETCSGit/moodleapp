// (C) Copyright 2015 Moodle Pty Ltd.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import { CoreNative } from '@features/native/services/native';
import { DownloadStatus } from '@/core/constants';
import { CoreFileHelper } from '@services/file-helper';
import { CoreFilepool } from '@services/filepool';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreLoadings } from '@services/overlays/loadings';
import { CorePlatform } from '@services/platform';
import { CoreSites } from '@services/sites';
import { CoreWSFile } from '@services/ws';
import { Translate } from '@singletons';
import { CoreLogger } from '@static/logger';
import { CoreMimetype } from '@static/mimetype';
import { CoreOpener } from '@static/opener';
import { coreIrclassSaveToAndroidDownloads } from './pdf-download';

const logger = CoreLogger.getInstance('CoreIrclassSaveToDevice');

/**
 * IRClass: save a file the site lets the learner download to the device, the same way on Android and iOS.
 *
 * - Android: a copy is saved in the public Download folder (no permission on Android 10+, asked once on 7 to 9), then a
 *   message says so and offers View.
 * - iOS: the system share sheet, with "Save to Files" (and "Save Image" or "Save Video" for photos and videos). iOS does
 *   not let an app save files without the learner choosing where. If the sheet cannot be shown, the file opens in the
 *   system preview, whose Share button offers the same.
 *
 * Never used for view-only files: those are not downloaded to the app at all.
 *
 * @param localPath Path or file:// URL of the file in the app storage.
 * @param fileName Real file name, used for the saved copy.
 * @param noAppToOpen Whether no app on the device can open the file (Android: the saved message does not offer View).
 */
export async function coreIrclassSaveFileToDevice(localPath: string, fileName: string, noAppToOpen = false): Promise<void> {
    const plugin = CoreNative.plugin('downloads');
    const name = cleanName(fileName || localPath.split('/').pop() || '');

    if (CorePlatform.isAndroid()) {
        await coreIrclassSaveToAndroidDownloads({
            localPath,
            fileName: name,
            mimeType: CoreMimetype.getMimeType(CoreMimetype.getFileExtension(name)) || 'application/octet-stream',
            savedMessage: 'core.irclasssavedtodownloads',
            permissionMessage: 'core.irclasssavetodownloadspermission',
            showView: !noAppToOpen,
        });

        return;
    }

    if (CorePlatform.isIOS() && plugin) {
        try {
            await plugin.share(localPath, name);

            return;
        } catch (error) {
            logger.error('Share sheet could not be shown, opening the preview instead', error);
        }
    }

    try {
        await CoreOpener.openFile(localPath);
    } catch (error) {
        CoreAlerts.showError(error);
    }
}

/**
 * IRClass: download a file of the site if needed (asking first when it is large), then save it to the device. Used by the
 * "Save to device" buttons of resources and folders.
 *
 * @param file File of the site.
 * @param component Component, to keep the downloaded file in the app storage.
 * @param componentId Component id.
 */
export async function coreIrclassDownloadAndSaveFile(
    file: CoreWSFile,
    component?: string,
    componentId?: string | number,
): Promise<void> {
    const fileUrl = CoreFileHelper.getFileUrl(file);
    if (!fileUrl) {
        return;
    }
    const siteId = CoreSites.getCurrentSiteId();

    const timemodified = CoreFileHelper.getFileTimemodified(file);

    let localPath: string;
    try {
        const state = await CoreFilepool.getFileStateByUrl(siteId, fileUrl, timemodified);
        if (state !== DownloadStatus.DOWNLOADED && file.filesize) {
            // Same warning as when downloading a big file in the app.
            await CoreAlerts.confirmDownloadSize({ size: file.filesize, total: true });
        }
    } catch {
        return; // Cancelled.
    }

    const loading = await CoreLoadings.show('core.downloading', true);
    try {
        localPath = await CoreFileHelper.downloadFile(
            fileUrl,
            component,
            componentId,
            timemodified,
            undefined,
            file,
            siteId,
        );
    } catch (error) {
        CoreAlerts.showError(error, { default: Translate.instant('core.errordownloading') });

        return;
    } finally {
        loading.dismiss();
    }

    await coreIrclassSaveFileToDevice(localPath, file.filename || '');
}

/**
 * IRClass (Android): a downloaded file that no app on the phone can open (for example a .xyz file) can be saved to the
 * phone's Downloads folder instead. Asks the learner first.
 *
 * @param path Local path of the downloaded file (in the app storage).
 * @param filename Real file name. Defaults to the name in the path.
 * @returns Whether the learner was asked (false when it cannot be offered: the usual error is shown then).
 */
export async function coreIrclassOfferSaveToDownloads(path: string, filename?: string): Promise<boolean> {
    if (!CorePlatform.isAndroid() || !CoreNative.plugin('downloads')) {
        return false;
    }

    try {
        await CoreAlerts.confirm(Translate.instant('core.irclasssavetodownloadsconfirm'), {
            header: Translate.instant('core.erroropenfilenoapp'),
            okText: Translate.instant('core.irclasssavetodownloads'),
        });
    } catch {
        return true; // Cancelled.
    }

    await coreIrclassSaveFileToDevice(path, filename || '', true);

    return true;
}

/**
 * Make a file name safe for the device storage.
 *
 * @param name File name.
 * @returns Safe name.
 */
function cleanName(name: string): string {
    return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'file';
}
