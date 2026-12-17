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

import { CoreSites } from '@services/sites';
import { CorePath } from '@static/path';
import { CoreUrl } from '@static/url';
import { CoreWait } from '@static/wait';
import { NativeHttp } from '@singletons';

/**
 * IRClass: get a view-only PDF for the app's own viewer, kept in memory only.
 *
 * The site refuses view-only PDFs on the routes the app normally uses (web service and token), but serves them inline on
 * the website file route to a logged-in user, for its own viewer. The app does the same with the native HTTP plugin:
 * it logs that client in with a one-time key (autologin) and asks for the file the way the website viewer does
 * (Sec-Fetch-Dest: empty). Nothing is written to the device.
 *
 * The native client keeps its website login. The key is limited by the site (one every few minutes per account), so
 * without a key the existing login is used only when it was made by the same app account; otherwise it is cleared and
 * the request fails (the caller then offers the website viewer), so a PDF is never fetched as another account.
 */

/**
 * The site gave no login key (it allows one per account every few minutes) and the client has no login of this account.
 */
export class CoreIrclassPdfNoLoginError extends Error {}

/** Site and user the native client is logged in as (from a key login), or undefined when unknown. */
let nativeLogin: { siteId: string; userId: number } | undefined;

/** Headers of a file request, as the website viewer sends them: the site serves the file inline, not as a page. */
const FILE_HEADERS = {
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Accept': 'application/pdf,*/*', // eslint-disable-line @typescript-eslint/naming-convention
};

/** Address of the site plugin's scripts. */
const PLUGIN_PATH = 'local/irclass_resrestrict/';

/** Longest wait for a conversion, in milliseconds (the site stops one after its limit, 120 s by default, up to 600 s). */
const CONVERT_MAX_WAIT = 660000;

/**
 * Get a view-only PDF of the current site.
 *
 * @param pdfUrl Website file address (pluginfile.php/...).
 * @returns PDF data.
 */
export async function coreIrclassFetchViewOnlyPdf(pdfUrl: string): Promise<Uint8Array> {
    await loginNativeClient();

    return getPdf(pdfUrl);
}

/**
 * The site could not make a PDF of a view-only Office document (Word, Excel, PowerPoint).
 */
export class CoreIrclassConvertError extends Error {

    /**
     * @param state "toolarge", "unavailable" (no converter on the site, or not a converted file) or "failed".
     * @param reason Reason of a failure given by the site ("timeout", "unreadable", "nooutput"), if any.
     */
    constructor(readonly state: 'toolarge' | 'unavailable' | 'failed', readonly reason = '') {
        super(`The site could not prepare the document (${state}${reason ? `: ${reason}` : ''})`);
    }

}

/**
 * Get the PDF the site makes of a view-only Office document (Word, Excel, PowerPoint), kept in memory only.
 *
 * Same as the website viewer: the made PDF is read from converted.php. If the site has not made it yet, convert.php is asked
 * to make it (with the website session key) and is asked again while another request is making it. The original document
 * is never requested.
 *
 * @param path File path on the site, from the context id on (for example "/123/mod_resource/content/0/notes.docx").
 * @param onPreparing Called when the site starts making the PDF, which can take up to a minute.
 * @returns PDF data.
 */
export async function coreIrclassFetchConvertedPdf(path: string, onPreparing?: () => void): Promise<Uint8Array> {
    await loginNativeClient();

    const siteUrl = CoreSites.getRequiredCurrentSite().getURL();
    const convertedUrl = CoreUrl.addParamsToUrl(CorePath.concatenatePaths(siteUrl, `${PLUGIN_PATH}converted.php`), { path });

    try {
        return await getPdf(convertedUrl);
    } catch (error) {
        const status = Number((error as { status?: number })?.status);
        if (status === 404) {
            throw new CoreIrclassConvertError('unavailable');
        }
        if (status !== 409) {
            throw error;
        }
        // 409: the PDF is not made yet.
    }

    onPreparing?.();

    // The website viewer page carries the session key that convert.php requires.
    const viewerPage = await NativeHttp.sendRequest(
        CoreUrl.addParamsToUrl(CorePath.concatenatePaths(siteUrl, `${PLUGIN_PATH}viewer.php`), { path }),
        { method: 'get', responseType: 'text' },
    );
    const sesskey = String(viewerPage.data ?? '').match(/"sesskey"\s*:\s*"([A-Za-z0-9]+)"/)?.[1];
    if (!sesskey) {
        nativeLogin = undefined;

        throw new Error('The site did not give a session key (not logged in)');
    }

    const convertUrl = CorePath.concatenatePaths(siteUrl, `${PLUGIN_PATH}convert.php`);
    const started = Date.now();
    for (;;) {
        const response = await NativeHttp.sendRequest(convertUrl, {
            method: 'post',
            data: { path, sesskey },
            serializer: 'urlencoded',
            responseType: 'json',
            headers: { Accept: 'application/json' }, // eslint-disable-line @typescript-eslint/naming-convention
            timeout: CONVERT_MAX_WAIT / 1000,
        });
        const result = (response.data ?? {}) as { status?: string; reason?: string };

        if (result.status === 'ready') {
            break;
        }
        if (result.status === 'toolarge' || result.status === 'unavailable') {
            throw new CoreIrclassConvertError(result.status);
        }
        if (result.status !== 'busy') {
            throw new CoreIrclassConvertError('failed', result.reason ?? '');
        }
        // Another request is making it: ask again shortly, as the website viewer does.
        if (Date.now() - started > CONVERT_MAX_WAIT) {
            throw new CoreIrclassConvertError('failed', 'timeout');
        }
        await CoreWait.wait(2000);
    }

    return getPdf(convertedUrl);
}

/**
 * Get a PDF from the site with the logged-in native client.
 *
 * @param url Address.
 * @returns PDF data.
 */
async function getPdf(url: string): Promise<Uint8Array> {
    return readPdf(await NativeHttp.sendRequest(url, { method: 'get', responseType: 'arraybuffer', headers: FILE_HEADERS }));
}

/**
 * Check that an answer is a PDF and return its data.
 *
 * @param response Answer of the native client (array buffer).
 * @param response.status HTTP status.
 * @param response.data Data.
 * @returns PDF data.
 */
function readPdf(response: { status: number; data?: unknown }): Uint8Array {
    const data = new Uint8Array(response.data as ArrayBuffer);
    // A PDF starts with "%PDF". Anything else (login page, error) is not usable.
    if (response.status < 200 || response.status >= 300 || data.length < 5 ||
        String.fromCharCode(data[0], data[1], data[2], data[3]) !== '%PDF') {
        nativeLogin = undefined;

        throw new Error(`The site did not send the PDF (HTTP ${response.status})`);
    }

    return data;
}

/**
 * Log the native client in to the website as the current app account, or keep its login if it already is.
 */
async function loginNativeClient(): Promise<void> {
    const site = CoreSites.getRequiredCurrentSite();
    const homeUrl = CorePath.concatenatePaths(site.getURL(), 'index.php');
    const autoLoginUrl = await site.getAutoLoginUrl(homeUrl, false);
    const sameAccount = nativeLogin?.siteId === site.getId() && nativeLogin.userId === site.getUserId();

    if (autoLoginUrl !== homeUrl) {
        // Start from a clean client so the key is not refused as "already logged in as someone else".
        NativeHttp.clearCookies();
        nativeLogin = undefined;

        // The site logs the client in on the autologin page and sets the login cookie on its redirect answer. The plugin
        // only keeps cookies of the answer it returns, so the redirect must not be followed or the cookie is lost. The
        // plugin ignores a per-request "false", so it is switched off globally just for this request.
        const followRedirect = NativeHttp.getFollowRedirect();
        NativeHttp.setFollowRedirect(false);
        try {
            await NativeHttp.sendRequest(autoLoginUrl, { method: 'get', responseType: 'text' });
        } catch (error) {
            // A redirect (3xx) is the expected answer: the login cookie was stored.
            const status = Number((error as { status?: number })?.status);
            if (!(status >= 300 && status < 400)) {
                throw error;
            }
        } finally {
            NativeHttp.setFollowRedirect(followRedirect);
        }

        nativeLogin = { siteId: site.getId(), userId: site.getUserId() };
    } else if (!sameAccount) {
        // No key and the client login may belong to another account: never use it.
        NativeHttp.clearCookies();
        nativeLogin = undefined;

        throw new CoreIrclassPdfNoLoginError('No login key available yet');
    }
}
