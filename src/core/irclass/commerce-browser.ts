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
 * - another account, stopped at once, before anything can be bought or filled in for it:
 *   - typed by hand (a page not logged in, such as the login page, was shown before): the page closes at once with a
 *     message (issue #152), and the next opening clears the session so that account is gone;
 *   - an old login already there when the browser opened (the learner typed nothing): it is logged out in the same
 *     browser and, once the page shows it is really logged out, the page first opened (checkout, registration...) opens
 *     again as the app account (with a key, or the website login page when the site gives no key now), with a notice in
 *     the page saying why. Another account after that closes the page with the message.
 *
 * The website remembers the last username typed (Moodle "Remember username" cookie, which the app cannot delete), so its
 * login page could suggest the other account again: the app empties that field unless it holds the app account.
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

/** Id of the notice shown in the page after another account was logged out. */
const NOTICE_ID = 'irclass-other-account-notice';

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

    checkPageAccounts(browser, site, url);

    return browser;
}

/**
 * Get the Moodle user of the page loaded in the browser.
 *
 * @param browser In-app browser.
 * @returns User id, 0 when not logged in, undefined when not a Moodle page or unknown.
 */
async function getPageUserId(browser: InAppBrowserObject): Promise<number | undefined> {
    const result = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: PAGE_USER_SCRIPT }));
    const userId = result?.[0];

    return typeof userId === 'number' ? userId : undefined;
}

/**
 * Log out the account of the page loaded in the browser.
 *
 * @param browser In-app browser.
 * @returns Whether the log-out was started.
 */
async function logOutPage(browser: InAppBrowserObject): Promise<boolean> {
    const result = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: PAGE_LOGOUT_SCRIPT }));

    return !!result?.[0];
}

/**
 * Show a notice at the top of the page loaded in the browser: another account was logged out, log in as the app account.
 *
 * @param browser In-app browser.
 * @param site App site.
 */
function showOtherAccountNotice(browser: InAppBrowserObject, site: CoreSite): void {
    const text = Translate.instant('core.irclassotheraccountloggedout', { $a: site.getInfo()?.fullname ?? '' });
    const code = '(function(id, text) { if (!document.body || document.getElementById(id)) { return; } ' +
        'var notice = document.createElement("div"); notice.id = id; notice.setAttribute("role", "alert"); ' +
        'notice.textContent = text; notice.style.cssText = "position: sticky; top: 0; z-index: 2147483647; margin: 0; ' +
        'padding: 12px 16px; background: #fff4e5; color: #663c00; border-bottom: 1px solid #ffb74d; ' +
        'font: 15px/1.4 sans-serif;"; document.body.insertBefore(notice, document.body.firstChild); })' +
        `(${JSON.stringify(NOTICE_ID)}, ${JSON.stringify(text)})`;

    CorePromiseUtils.ignoreErrors(browser.executeScript({ code }));
}

/**
 * Empty the username field of the website login page unless it holds the app account (the website remembers the last
 * username typed, which can be another account).
 *
 * @param browser In-app browser.
 * @param site App site.
 */
function clearRememberedUsername(browser: InAppBrowserObject, site: CoreSite): void {
    const ownUsername = (site.getInfo()?.username ?? '').toLowerCase();
    const code = '(function(own) { var fields = document.querySelectorAll("input[name=\\"username\\"]"); ' +
        'for (var i = 0; i < fields.length; i++) { ' +
        'if (fields[i].value && fields[i].value.trim().toLowerCase() !== own) { fields[i].value = ""; } } })' +
        `(${JSON.stringify(ownUsername)})`;

    CorePromiseUtils.ignoreErrors(browser.executeScript({ code }));
}

/**
 * Check the account of every site page loaded in the browser. Another account is logged out and the page opened again as
 * the app account (see above).
 *
 * @param browser In-app browser.
 * @param site App site.
 * @param startUrl Page first opened (checkout, registration...), opened again after logging out another account.
 */
function checkPageAccounts(browser: InAppBrowserObject, site: CoreSite, startUrl: string): void {
    let loggedOutOtherAccount = false; // Another account was already logged out in this browser.
    let reopenAfterLogout = false; // Open the first page again once the other account is really logged out.
    let logoutRetried = false; // The log-out was started again because the account was still logged in.
    let showNotice = false; // Show the notice in the pages until the app account is logged in.
    let sawLoggedOutPage = false; // A page not logged in (login page) was shown: another account now was typed by hand.

    const isOtherAccount = (userId?: number): userId is number =>
        !!userId && userId > 1 && userId !== site.getUserId();

    const closeWithMessage = (otherUserId: number): void => {
        // Remembered, so the next time the browser opens with a cleared session (that account is gone).
        setBrowserLogin({ siteId: site.getId(), userId: otherUserId });
        browser.close();
        CoreAlerts.show({
            header: Translate.instant('core.irclassotheraccounttitle'),
            message: Translate.instant('core.irclassotheraccount', { $a: site.getInfo()?.fullname ?? '' }),
        });
    };

    const loadStop = browser.on('loadstop').subscribe(async (event) => {
        const url = event.url || '';

        if (!url || url.includes('/login/logout.php')) {
            return; // Unknown page, or still logging out.
        }

        if (reopenAfterLogout) {
            const userId = await getPageUserId(browser);
            if (isOtherAccount(userId)) {
                // Not logged out yet (the log-out page was not reached, or the page navigated away before it): never
                // open the app account's page now, the website refuses a key login while another account is logged in.
                if (!logoutRetried) {
                    logoutRetried = true;
                    if (await logOutPage(browser)) {
                        return;
                    }
                }

                reopenAfterLogout = false;
                closeWithMessage(userId);

                return;
            }

            // Logged out: open the first page again as the app account (with a key when the site gives one now,
            // otherwise the website login page, which returns to the page after the login). Not the page where the
            // other account was found: it can be a page that only works logged in as that account (policy agreement).
            reopenAfterLogout = false;
            const pageUrl = await site.getAutoLoginUrl(startUrl, false);
            browser.executeScript({ code: `window.location.href = ${JSON.stringify(pageUrl)};` });

            return;
        }

        if (!site.containsUrl(url)) {
            return; // Payment gateway or other website: no Moodle account there.
        }

        const pageUserId = await getPageUserId(browser);
        if (!pageUserId || pageUserId <= 1) {
            // Not a Moodle page, not logged in (login page) or guest.
            if (pageUserId === 0) {
                sawLoggedOutPage = true;
                if (showNotice) {
                    showOtherAccountNotice(browser, site);
                }
                clearRememberedUsername(browser, site);
            }

            return;
        }

        if (pageUserId === site.getUserId()) {
            setBrowserLogin({ siteId: site.getId(), userId: pageUserId });
            if (showNotice) {
                showNotice = false;
                showOtherAccountNotice(browser, site);
            }

            return;
        }

        // Another account: stop here, before anything is bought or filled in for it.
        setBrowserLogin(undefined);

        if (!loggedOutOtherAccount && !sawLoggedOutPage) {
            // An old login already there when the browser opened (for example from before switching account in the
            // app, the learner typed nothing): log it out and open the first page again.
            loggedOutOtherAccount = true;
            if (await logOutPage(browser)) {
                reopenAfterLogout = true;
                showNotice = true;

                return;
            }
        }

        // Logged in by hand as another account (after the login page), or again after it was logged out, or it could not
        // be logged out: close at once with a message (#152).
        closeWithMessage(pageUserId);
    });

    const exit = browser.on('exit').subscribe(() => {
        loadStop.unsubscribe();
        exit.unsubscribe();
    });
}
