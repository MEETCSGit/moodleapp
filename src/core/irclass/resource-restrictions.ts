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

import { Injectable } from '@angular/core';
import { CoreCacheUpdateFrequency } from '@/core/constants';
import { CoreModals } from '@services/overlays/modals';
import { CorePlatform } from '@services/platform';
import { CoreMimetype } from '@static/mimetype';
import { CoreSites } from '@services/sites';
import { CoreAlerts } from '@services/overlays/alerts';
import { CorePath } from '@static/path';
import { CoreUrl } from '@static/url';
import { makeSingleton, Translate } from '@singletons';
import { coreIrclassOpenCommercePage } from './commerce-browser';

const WS_GET_POLICY = 'local_irclass_resrestrict_get_effective_policy';
const ROOT_CACHE_KEY = 'CoreIrclassResRestrict:';
const PDF_VIEWER_PATH = 'local/irclass_resrestrict/thirdparty/pdfjs/web/viewer.html';

/** Activities whose files the site plugin can restrict (handled "file", "folder" and "embedded", and the H5P package). */
const RESTRICTABLE_MODULES = ['resource', 'folder', 'page', 'book', 'label', 'h5pactivity'];

/** Spreadsheet types the site converts to PDF with one page per sheet. */
const SPREADSHEET_EXTENSIONS = ['xls', 'xlsx', 'xlsm', 'ods'];

/** Components that show activity content with embedded files, and their activity type. */
const EMBEDDING_COMPONENTS: Record<string, string> = {
    mmaModPage: 'page',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    AddonModPage: 'page',
    mmaModBook: 'book',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    AddonModBook: 'book',
    mmaModLabel: 'label',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    AddonModLabel: 'label',
};

/**
 * IRClass resource restrictions (site plugin local_irclass_resrestrict).
 *
 * The site decides, file by file, whether a course file is "view only" or can be downloaded (site, category, course and
 * file settings, locks, file type list, plugin on or off) and refuses view-only files on the routes the app downloads
 * through. The app asks the site for the decision of an activity (local_irclass_resrestrict_get_effective_policy) and:
 * - opens a view-only PDF in the website PDF viewer (no download button) instead of downloading it;
 * - shows a view-only Word, Excel or PowerPoint document from the PDF the site makes of it;
 * - explains that a view-only file without viewer (for example a zip file) cannot be opened;
 * - does not offer offline download of activities with view-only files;
 * - plays an H5P activity whose package is view-only with the online player, without downloading the package.
 * The site still enforces everything; this only lets the app behave sensibly.
 */
@Injectable({ providedIn: 'root' })
export class CoreIrclassResRestrictService {

    /**
     * Whether the site has the plugin's web service for the app.
     *
     * @returns Whether it does.
     */
    isAvailable(): boolean {
        return !!CoreSites.getCurrentSite()?.wsAvailable(WS_GET_POLICY);
    }

    /**
     * Whether an activity type can have restricted files.
     *
     * @param modName Activity type.
     * @returns Whether it can.
     */
    isRestrictableModule(modName: string): boolean {
        return RESTRICTABLE_MODULES.includes(modName);
    }

    /**
     * Get the decision of every file of an activity.
     *
     * @param cmid Course module id.
     * @param fresh Ask the site even if a recent answer is saved (when opening a file). The saved answer is used offline.
     * @returns Files with their decision, or undefined when the site does not say (no plugin, error).
     */
    async getModuleFiles(cmid: number, fresh = false): Promise<CoreIrclassResRestrictFile[] | undefined> {
        if (!this.isAvailable()) {
            return;
        }

        try {
            const site = CoreSites.getRequiredCurrentSite();
            const result = await site.read<{ files: CoreIrclassResRestrictFile[] }>(WS_GET_POLICY, { cmid }, {
                cacheKey: `${ROOT_CACHE_KEY}${cmid}`,
                updateFrequency: CoreCacheUpdateFrequency.OFTEN,
                getFromCache: !fresh,
                emergencyCache: true,
            });

            return result.files;
        } catch {
            return;
        }
    }

    /**
     * Forget the saved decision of an activity, so the next check asks the site (course refreshed).
     *
     * @param modName Activity type.
     * @param cmid Course module id.
     */
    async invalidateModule(modName: string, cmid: number): Promise<void> {
        if (!this.isRestrictableModule(modName) || !this.isAvailable()) {
            return;
        }

        await CoreSites.getRequiredCurrentSite().invalidateWsCacheForKey(`${ROOT_CACHE_KEY}${cmid}`);
    }

    /**
     * Whether an activity has a file that cannot be downloaded, so it must not be offered for offline download.
     *
     * For an H5P activity only the package counts: it is what the app downloads. The site decides the video and audio inside
     * it separately, for its own player.
     *
     * @param modName Activity type.
     * @param cmid Course module id.
     * @param fresh Ask the site even if a recent answer is saved (when opening the activity).
     * @returns Whether it has.
     */
    async hasViewOnlyFiles(modName: string, cmid: number, fresh = false): Promise<boolean> {
        if (!this.isRestrictableModule(modName)) {
            return false;
        }

        const files = await this.getModuleFiles(cmid, fresh);
        const relevant = modName === 'h5pactivity'
            ? files?.filter((file) => CoreMimetype.getFileExtension(file.filename)?.toLowerCase() === 'h5p')
            : files;

        return !!relevant?.some((file) => !file.candownload);
    }

    /**
     * Get the names (path and name in the activity) of the view-only files of an activity.
     *
     * @param cmid Course module id.
     * @param fresh Ask the site even if a recent answer is saved.
     * @returns Names, empty when none or when the site does not say.
     */
    async getViewOnlyNames(cmid: number, fresh = false): Promise<Set<string>> {
        const files = await this.getModuleFiles(cmid, fresh);

        return new Set((files ?? []).filter((file) => !file.candownload).map((file) => file.filename));
    }

    /**
     * Key of a file of the activity contents, as the site names it ("/path/name").
     *
     * @param file File.
     * @param file.filepath Path inside the activity.
     * @param file.filename File name.
     * @returns Key.
     */
    fileKey(file: { filepath?: string; filename?: string }): string {
        return CorePath.concatenatePaths(file.filepath || '/', file.filename || '');
    }

    /**
     * Whether a file embedded in activity content (Page, Book, Label) is view-only video or audio, which must be streamed
     * and never saved on the device.
     *
     * @param component Component showing the content.
     * @param componentId Course module id.
     * @param url File address.
     * @returns Whether it is.
     */
    async isViewOnlyEmbeddedMedia(component: string | undefined, componentId: string | number | undefined, url: string):
    Promise<boolean> {
        const modName = component ? EMBEDDING_COMPONENTS[component] : undefined;
        const cmid = Number(componentId);
        if (!modName || !cmid || !this.getMediaKind(url)) {
            return false;
        }

        const names = await this.getViewOnlyNames(cmid);
        if (!names.size) {
            return false;
        }
        let path = this.getFilePath(url) ?? '';
        try {
            path = decodeURIComponent(path);
        } catch {
            // Keep it encoded.
        }

        return [...names].some((name) => path.endsWith(name));
    }

    /**
     * Get the decision of one file of an activity.
     *
     * @param cmid Course module id.
     * @param file File of the activity contents.
     * @param file.filepath Path inside the activity, for example "/".
     * @param file.filename File name.
     * @returns Decision, or undefined when the site does not say.
     */
    async getFileDecision(
        cmid: number,
        file: { filepath?: string; filename?: string },
    ): Promise<CoreIrclassResRestrictFile | undefined> {
        const files = await this.getModuleFiles(cmid, true);
        if (!files) {
            return;
        }
        const name = CorePath.concatenatePaths(file.filepath || '/', file.filename || '');

        return files.find((item) => item.filename === name) ?? (files.length === 1 ? files[0] : undefined);
    }

    /**
     * Handle a view-only file the way the website does, if it is one. Nothing is saved on the device or given to another app.
     * - PDF viewer: the site's PDF viewer, full screen.
     * - Converted viewer (Word, Excel, PowerPoint): the PDF the site makes of it, in the app's PDF viewer.
     * - Video and audio: the app's own player, streamed from the site.
     * - Images and text files: shown by the app itself, in memory only.
     * - Other files shown natively: the site's file route, full screen.
     * - No viewer: explains that it cannot be opened.
     *
     * @param cmid Course module id.
     * @param file File of the activity contents.
     * @param file.filepath Path inside the activity.
     * @param file.filename File name.
     * @param file.fileurl File address.
     * @returns "handled" when the file was a view-only file (shown or explained; the caller must not download or open it),
     *          undefined when it is not view-only.
     */
    async handleViewOnly(
        cmid: number,
        file: { filepath?: string; filename?: string; fileurl?: string },
    ): Promise<'handled' | undefined> {
        const decision = await this.getFileDecision(cmid, file);
        if (!decision || decision.candownload) {
            return;
        }

        const media = file.fileurl ? this.getMediaKind(file.filename || file.fileurl) : undefined;
        if (decision.viewer === 'native' && media && file.fileurl) {
            // The site streams view-only media to the app (its "Mobile app media" setting); the player never saves it.
            const url = await CoreSites.getRequiredCurrentSite().checkAndFixPluginfileURL(file.fileurl);
            // Loaded when needed: the player uses the shared module, which uses this service.
            const { CoreIrclassMediaPlayerComponent } = await import('./media-player/media-player');
            await CoreModals.openModal({
                component: CoreIrclassMediaPlayerComponent,
                componentProps: { title: file.filename || '', url, isAudio: media === 'audio' },
                cssClass: 'core-modal-fullscreen',
            });

            return 'handled';
        }

        // Images and text files are shown by the app whatever viewer the site has for them: a CSV set to the PDF viewer on the
        // site would otherwise be read as a PDF and fail. The site serves them inline to the app either way.
        const fileKind = decision.viewer === 'native' || decision.viewer === 'pdfjs'
            ? this.getInAppFileKind(file.filename || file.fileurl || '')
            : undefined;
        const webFileUrl = file.fileurl ? this.getWebFileUrl(file.fileurl) : undefined;
        if (fileKind && webFileUrl && CorePlatform.isMobile()) {
            // An image or a text file: shown by the app itself, kept in memory only, instead of in a browser (which shows the
            // website login page when the site gives no login key at that moment). The website is offered if it fails.
            const { CoreIrclassPdfViewerComponent } = await import('./pdf-viewer/pdf-viewer');
            await CoreModals.openModal({
                component: CoreIrclassPdfViewerComponent,
                componentProps: {
                    title: file.filename || '',
                    fileUrl: webFileUrl,
                    fileKind,
                    openFallback: () => this.openWebsiteViewer(webFileUrl),
                },
                cssClass: 'core-modal-fullscreen',
            });

            return 'handled';
        }

        const websitePageUrl = file.fileurl ? this.getWebsiteViewerPageUrl(file.fileurl) : undefined;
        if (decision.viewer === 'converted' && websitePageUrl) {
            // A Word, Excel or PowerPoint document: the site shows the PDF it makes of it, never the original.
            const path = this.getDecodedFilePath(file.fileurl ?? '');
            if (path && CorePlatform.isMobile()) {
                // Shown by the app's own PDF viewer, kept in memory only; the website viewer page is offered if it fails.
                const { CoreIrclassPdfViewerComponent } = await import('./pdf-viewer/pdf-viewer');
                await CoreModals.openModal({
                    component: CoreIrclassPdfViewerComponent,
                    componentProps: {
                        title: file.filename || '',
                        convertedPath: path,
                        // A spreadsheet is converted with one page per sheet: shown at its real size from the top left.
                        spreadsheet: SPREADSHEET_EXTENSIONS.includes(
                            CoreMimetype.getFileExtension(file.filename || path)?.toLowerCase() ?? '',
                        ),
                        openFallback: () => this.openWebsiteViewer(websitePageUrl),
                    },
                    cssClass: 'core-modal-fullscreen',
                });
            } else {
                await this.openWebsiteViewer(websitePageUrl);
            }

            return 'handled';
        }

        const viewerUrl = decision.viewer === 'pdfjs' && file.fileurl
            ? this.getViewerUrl(file.fileurl)
            : (decision.viewer === 'native' && file.fileurl ? this.getWebFileUrl(file.fileurl) : undefined);
        if (viewerUrl) {
            const openWebsiteViewer = (url = viewerUrl): Promise<void> => this.openWebsiteViewer(url);
            const pdfUrl = file.fileurl && decision.viewer === 'pdfjs' ? this.getWebFileUrl(file.fileurl) : undefined;

            if (pdfUrl && CorePlatform.isMobile()) {
                // A PDF is shown by the app's own viewer (pdf.js legacy build shipped with the app, works on older Android
                // WebViews), kept in memory only. The website viewer is offered if the PDF cannot be fetched.
                // Loaded when needed: the viewer uses the shared module, which uses this service.
                const { CoreIrclassPdfViewerComponent } = await import('./pdf-viewer/pdf-viewer');
                await CoreModals.openModal({
                    component: CoreIrclassPdfViewerComponent,
                    componentProps: {
                        title: file.filename || '',
                        pdfUrl,
                        // The website viewer page (with the site layout): it asks for a login when the browser has none,
                        // unlike the bare PDF.js page, which would show an empty viewer.
                        openFallback: () => openWebsiteViewer(this.getWebsiteViewerPageUrl(file.fileurl ?? '') ?? viewerUrl),
                    },
                    cssClass: 'core-modal-fullscreen',
                });

                return 'handled';
            }

            await openWebsiteViewer();

            return 'handled';
        }

        await CoreAlerts.show({
            header: Translate.instant('core.irclassviewonlytitle'),
            message: Translate.instant('core.irclassviewonlyunsupported'),
        });

        return 'handled';
    }

    /**
     * Whether a file is view-only, so it must never be shown from a downloaded or embedded copy, only with handleViewOnly.
     *
     * @param cmid Course module id.
     * @param file File of the activity contents.
     * @param file.filepath Path inside the activity.
     * @param file.filename File name.
     * @returns Whether it is.
     */
    async mustUseViewer(cmid: number, file: { filepath?: string; filename?: string }): Promise<boolean> {
        const decision = await this.getFileDecision(cmid, file);

        return !!decision && !decision.candownload;
    }

    /**
     * Get the address of the website page that shows a view-only PDF (viewer.php, with the site layout; it requires a login).
     *
     * @param fileUrl File address.
     * @returns Page address, or undefined if the address is not a site file.
     */
    protected getWebsiteViewerPageUrl(fileUrl: string): string | undefined {
        const path = this.getDecodedFilePath(fileUrl);
        if (!path) {
            return;
        }

        return CoreUrl.addParamsToUrl(
            CorePath.concatenatePaths(CoreSites.getRequiredCurrentSite().getURL(), 'local/irclass_resrestrict/viewer.php'),
            { path },
        );
    }

    /**
     * Show a website page full screen: no website around it, no address bar and no navigation buttons, just Close. Same
     * login rules as the buying pages, so never shown as another account. A real browser window (not a frame inside an app
     * screen) keeps the site login working on iOS and Android alike.
     *
     * @param url Page address.
     */
    protected async openWebsiteViewer(url: string): Promise<void> {
        await coreIrclassOpenCommercePage(url, {
            location: CorePlatform.isIOS() ? 'no' : 'yes',
            hideurlbar: 'yes',
            hidenavigationbuttons: 'yes',
            closebuttoncaption: Translate.instant('core.close'),
        });
    }

    /**
     * Get the path of a site file after pluginfile.php (from the context id on), decoded as the site names it.
     *
     * @param fileUrl File address (pluginfile, webservice/pluginfile or tokenpluginfile).
     * @returns Path, or undefined if the address is not a site file.
     */
    protected getDecodedFilePath(fileUrl: string): string | undefined {
        const path = this.getFilePath(fileUrl);
        if (!path) {
            return;
        }
        try {
            return decodeURIComponent(path);
        } catch {
            return path; // Keep it encoded.
        }
    }

    /**
     * Whether the app shows a view-only file itself, from its name: images (not SVG, which can carry scripts) and plain text.
     *
     * @param name File name or address.
     * @returns "image", "text" or undefined.
     */
    protected getInAppFileKind(name: string): 'image' | 'text' | undefined {
        const extension = CoreMimetype.getFileExtension(name.split('?')[0])?.toLowerCase();
        const mimetype = extension ? CoreMimetype.getMimeType(extension) : undefined;
        if (mimetype?.startsWith('image/') && mimetype !== 'image/svg+xml') {
            return 'image';
        }
        if (mimetype === 'text/plain' || mimetype === 'text/csv' || extension === 'txt' || extension === 'csv') {
            return 'text';
        }
    }

    /**
     * Whether a file is video or audio, from its name.
     *
     * @param name File name or address.
     * @returns "video", "audio" or undefined.
     */
    protected getMediaKind(name: string): 'video' | 'audio' | undefined {
        const extension = CoreMimetype.getFileExtension(name.split('?')[0]);
        const mimetype = extension ? CoreMimetype.getMimeType(extension) : undefined;
        if (mimetype?.startsWith('video/')) {
            return 'video';
        }
        if (mimetype?.startsWith('audio/')) {
            return 'audio';
        }
    }

    /**
     * Get the website address of a file (the route the site shows view-only files inline on, with the site session).
     *
     * @param fileUrl File address (pluginfile, webservice/pluginfile or tokenpluginfile).
     * @returns Website file address, or undefined if the address is not a site file.
     */
    protected getWebFileUrl(fileUrl: string): string | undefined {
        const path = this.getFilePath(fileUrl);

        return path ? CorePath.concatenatePaths(CoreSites.getRequiredCurrentSite().getURL(), `pluginfile.php${path}`) : undefined;
    }

    /**
     * Get the path of a site file after pluginfile.php (from the context id on).
     *
     * @param fileUrl File address (pluginfile, webservice/pluginfile or tokenpluginfile).
     * @returns Path, or undefined if the address is not a site file.
     */
    protected getFilePath(fileUrl: string): string | undefined {
        // tokenpluginfile.php/<token>/<contextid>/... or (webservice/)pluginfile.php/<contextid>/...
        const address = fileUrl.split('?')[0];
        const match = address.match(/\/tokenpluginfile\.php\/[^/]+(\/\d+\/.+)$/) ?? address.match(/\/pluginfile\.php(\/\d+\/.+)$/);

        return match?.[1];
    }

    /**
     * Get the address of the site's PDF viewer (PDF.js, without download, print or open buttons) showing a file. The viewer
     * reads the file through the website file route, which serves view-only PDFs to it inline.
     *
     * @param fileUrl File address (pluginfile, webservice/pluginfile or tokenpluginfile).
     * @returns Viewer address, or undefined if the address is not a site file.
     */
    getViewerUrl(fileUrl: string): string | undefined {
        // Website file route (the viewer is logged in with the site session), path as the site encodes it.
        const pdfUrl = this.getWebFileUrl(fileUrl);
        if (!pdfUrl) {
            return;
        }

        return CoreUrl.addParamsToUrl(
            CorePath.concatenatePaths(CoreSites.getRequiredCurrentSite().getURL(), PDF_VIEWER_PATH),
            { file: pdfUrl },
            { anchor: 'pagemode=none' }, // Open on the page, without the sidebar.
        );
    }

}

export const CoreIrclassResRestrict = makeSingleton(CoreIrclassResRestrictService);

/**
 * Decision of one file, from local_irclass_resrestrict_get_effective_policy.
 */
export type CoreIrclassResRestrictFile = {
    filename: string; // Path and name in the activity, for example "/notes.pdf".
    policy: 'viewonly' | 'download';
    viewer: 'pdfjs' | 'native' | 'converted' | 'none'; // converted: Office document shown from a PDF the site makes.
    candownload: boolean;
};
