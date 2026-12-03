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
 * IRClass: open the website buying pages (checkout, enrolment, order) in the in-app browser, never logged in as another
 * account, and without asking the learner to log in again when buying twice in a row.
 *
 * The in-app browser keeps its website login between visits, also after switching account in the app. The app logs it in
 * with a one-time key, but the site gives at most one key per account every few minutes (autologinmintimebetweenreq).
 *
 * - Key given: open with a cleared session and the key, so the browser is logged in as the app account.
 * - No key (the site gives one every few minutes, and other app pages use them too): keep the browser login. Reopening
 *   a buying page right after a key login, or after an app restart, then needs no new login.
 * - The browser is known to be logged in as another account (a key login or a page check of another app account, or a
 *   page check below): open with a cleared session, so that account is gone.
 *
 * Every site page loaded by this browser is checked (Moodle pages carry the user id, M.cfg.userId):
 * - the app account: fine, and remembered;
 * - not logged in (the website login page shows when there was no key): the learner may log in, as themselves only;
 * - another account (logged in by hand, or an old login): the page closes at once with a message, before anything can be
 *   bought or filled in for that account, and the next opening clears that login (issue #152).
 */

/** Site and user the in-app browser is logged in as (from a key login or a checked page), or undefined when unknown. */
let browserLogin: { siteId: string; userId: number } | undefined;

/** Whether the in-app browser was found logged in as another account: clear its session the next time. */
let otherAccountFound = false;

/** Script run in a loaded page: the Moodle user id of the page (0 when not logged in, undefined when not a Moodle page). */
const PAGE_USER_SCRIPT = '(function() { return window.M && M.cfg ? Number(M.cfg.userId) || 0 : undefined; })()';

CoreEvents.on(CoreEvents.IAB_LOAD_START, (event) => {
    const url = event.url || '';
    if (url.includes('/admin/tool/mobile/autologin.php')) {
        const site = CoreSites.getCurrentSite();
        const userId = Number(CoreUrl.extractUrlParams(url).userid);
        browserLogin = site && userId && site.containsUrl(url) ? { siteId: site.getId(), userId } : undefined;
    } else if (/\/login\/(index|logout)\.php/.test(url)) {
        browserLogin = undefined;
    }
});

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
    const clearSession = hasKey || otherAccountFound || knownOtherAccount;

    if (clearSession) {
        // The key login is recorded by the load listener above.
        browserLogin = undefined;
        otherAccountFound = false;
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
 * Check the account of every site page loaded in the browser, and close it when it is another account (see above).
 *
 * @param browser In-app browser.
 * @param site App site.
 */
function checkPageAccounts(browser: InAppBrowserObject, site: CoreSite): void {
    const loadStop = browser.on('loadstop').subscribe(async (event) => {
        if (!event.url || !site.containsUrl(event.url)) {
            return; // Payment gateway or other website: no Moodle account there.
        }

        const result = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: PAGE_USER_SCRIPT }));
        const pageUserId = Number(result?.[0]);
        if (!pageUserId || pageUserId <= 1) {
            return; // Not a Moodle page, not logged in (login page) or guest.
        }

        if (pageUserId === site.getUserId()) {
            browserLogin = { siteId: site.getId(), userId: pageUserId };

            return;
        }

        // Another account: stop here, before anything is bought or filled in for it.
        browserLogin = undefined;
        otherAccountFound = true;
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
