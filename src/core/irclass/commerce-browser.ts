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

import { CoreSite } from '@classes/sites/site';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreSites } from '@services/sites';
import { CoreEvents } from '@static/events';
import { CoreOpener } from '@static/opener';
import { CorePromiseUtils } from '@static/promise-utils';
import { CoreUrl } from '@static/url';
import { Translate } from '@singletons';
import { InAppBrowserObject, InAppBrowserOptions } from '@awesome-cordova-plugins/in-app-browser/ngx';

/**
 * IRClass: open the website buying pages (checkout, enrolment, order) in the in-app browser, always logged in as the app
 * account, and without asking the learner to log in again when buying twice in a row.
 *
 * The in-app browser keeps its website login between visits, also after switching account in the app and after an app
 * restart. The app logs it in with a one-time key, but the site gives at most one key per account every few minutes
 * (autologinmintimebetweenreq), and other app pages (embedded content, PDFs) use keys too.
 *
 * - Key given: open with a cleared session and the key, so the browser is logged in as the app account.
 * - No key: keep the browser login. Reopening a buying page right after a key login, or after an app restart, then needs
 *   no new login.
 * - The browser is known to be logged in as another account (remembered, also across app restarts, from key logins and
 *   page checks): open with a cleared session, so that account is gone (#153, after switching account).
 *
 * Every site page loaded by this browser is checked (Moodle pages carry the user id, M.cfg.userId):
 * - the app account: fine, and remembered;
 * - not logged in (the website login page shows when there was no key): the learner may log in, as themselves only;
 * - another account (an old login the app did not know about): that account is logged out in the same browser at once,
 *   before anything can be bought or filled in for it, and the page opens again as the app account (with a key, or the
 *   website login page when the site gives no key now). If the learner then logs in by hand as another account again,
 *   the page closes with a message (issue #152).
 */

/** Site and user the in-app browser is logged in as. */
type BrowserLogin = { siteId: string; userId: number };

/** Local storage key of the browser login, kept across app restarts. */
const BROWSER_LOGIN_STORAGE_KEY = 'CoreIrclassCommerceBrowserLogin';

/** Site and user the in-app browser is logged in as (from a key login or a checked page), or undefined when unknown. */
let browserLogin = readBrowserLogin();

/** Script run in a loaded page: the Moodle user id of the page (0 when not logged in, undefined when not a Moodle page). */
const PAGE_USER_SCRIPT = '(function() { return window.M && M.cfg ? Number(M.cfg.userId) || 0 : undefined; })()';

/** Script run in a page logged in as another account: log it out (Moodle logout with the page session key). */
const PAGE_LOGOUT_SCRIPT = '(function() { if (!window.M || !M.cfg || !M.cfg.sesskey) { return false; } ' +
    'window.location.href = M.cfg.wwwroot + "/login/logout.php?sesskey=" + M.cfg.sesskey; return true; })()';

CoreEvents.on(CoreEvents.IAB_LOAD_START, (event) => {
    const url = event.url || '';
    if (url.includes('/admin/tool/mobile/autologin.php')) {
        const site = CoreSites.getCurrentSite();
        const userId = Number(CoreUrl.extractUrlParams(url).userid);
        setBrowserLogin(site && userId && site.containsUrl(url) ? { siteId: site.getId(), userId } : undefined);
    } else if (/\/login\/(index|logout)\.php/.test(url)) {
        setBrowserLogin(undefined);
    }
});

/**
 * Read the remembered browser login.
 *
 * @returns Browser login, undefined when unknown.
 */
function readBrowserLogin(): BrowserLogin | undefined {
    try {
        const login = JSON.parse(localStorage.getItem(BROWSER_LOGIN_STORAGE_KEY) ?? 'null');

        return login && typeof login.siteId === 'string' && typeof login.userId === 'number' ? login : undefined;
    } catch {
        return;
    }
}

/**
 * Remember the browser login, also across app restarts.
 *
 * @param login Browser login, undefined when unknown (not logged in, or logged out).
 */
function setBrowserLogin(login: BrowserLogin | undefined): void {
    browserLogin = login;

    try {
        if (login) {
            localStorage.setItem(BROWSER_LOGIN_STORAGE_KEY, JSON.stringify(login));
        } else {
            localStorage.removeItem(BROWSER_LOGIN_STORAGE_KEY);
        }
    } catch {
        // Not remembered after a restart: the page check below still handles it.
    }
}

/**
 * Open a website page in the in-app browser, logged in as the app account (see above). Used for the buying pages and the
 * view-only PDF viewer.
 *
 * @param url Website page.
 * @param options Extra in-app browser display options (for example to hide the address bar).
 * @returns In-app browser.
 */
export async function coreIrclassOpenCommercePage(url: string, options: InAppBrowserOptions = {}): Promise<InAppBrowserObject> {
    const site = CoreSites.getRequiredCurrentSite();
    const autoLoginUrl = await site.getAutoLoginUrl(url);
    const hasKey = autoLoginUrl !== url;
    // Known to be logged in as another account (for example the app switched account since): don't even show it.
    const knownOtherAccount = !!browserLogin &&
        (browserLogin.siteId !== site.getId() || browserLogin.userId !== site.getUserId());
    const clearSession = hasKey || knownOtherAccount;

    if (clearSession) {
        // The key login is recorded by the load listener above.
        setBrowserLogin(undefined);
    }

    const browser = CoreOpener.openInApp(autoLoginUrl, {
        ...options,
        originalUrl: url,
        clearsessioncache: clearSession ? 'yes' : 'no',
    });

    checkPageAccounts(browser, site);

    return browser;
}

/**
 * Check the account of every site page loaded in the browser. Another account is logged out and the page opened again as
 * the app account (see above).
 *
 * @param browser In-app browser.
 * @param site App site.
 */
function checkPageAccounts(browser: InAppBrowserObject, site: CoreSite): void {
    let loggedOutOtherAccount = false; // Another account was already logged out in this browser.
    let pageToReopen: string | undefined; // Page to open again once the other account is logged out.

    const loadStop = browser.on('loadstop').subscribe(async (event) => {
        const url = event.url || '';

        if (pageToReopen) {
            if (url.includes('/login/logout.php')) {
                return; // Still logging out.
            }

            // Logged out: open the page again as the app account (with a key when the site gives one now, otherwise the
            // website login page, which returns to the page after the login).
            const page = pageToReopen;
            pageToReopen = undefined;
            const pageUrl = await site.getAutoLoginUrl(page, false);
            browser.executeScript({ code: `window.location.href = ${JSON.stringify(pageUrl)};` });

            return;
        }

        if (!url || !site.containsUrl(url)) {
            return; // Payment gateway or other website: no Moodle account there.
        }

        const result = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: PAGE_USER_SCRIPT }));
        const pageUserId = Number(result?.[0]);
        if (!pageUserId || pageUserId <= 1) {
            return; // Not a Moodle page, not logged in (login page) or guest.
        }

        if (pageUserId === site.getUserId()) {
            setBrowserLogin({ siteId: site.getId(), userId: pageUserId });

            return;
        }

        // Another account: stop here, before anything is bought or filled in for it.
        setBrowserLogin(undefined);

        if (!loggedOutOtherAccount) {
            // An old login (for example from before switching account in the app): log it out and open the page again.
            loggedOutOtherAccount = true;
            const logout = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: PAGE_LOGOUT_SCRIPT }));
            if (logout?.[0]) {
                pageToReopen = url;

                return;
            }
        }

        // Logged in by hand as another account again (or it could not be logged out): close with a message.
        browser.close();
        CoreAlerts.show({
            header: Translate.instant('core.irclassotheraccounttitle'),
            message: Translate.instant('core.irclassotheraccount', { $a: site.getInfo()?.fullname ?? '' }),
        });
    });

    const exit = browser.on('exit').subscribe(() => {
        loadStop.unsubscribe();
        exit.unsubscribe();
    });
}
