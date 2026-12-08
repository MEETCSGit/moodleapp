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

import { CoreAlerts } from '@services/overlays/alerts';
import { CoreSites } from '@services/sites';
import { CorePath } from '@static/path';
import { CorePromiseUtils } from '@static/promise-utils';
import { CoreUrl } from '@static/url';
import { Translate } from '@singletons';
import { coreIrclassOpenCommercePage } from './commerce-browser';

/**
 * IRClass: Corporate / Bulk Enquiry (site plugin local_irclass_corpenquiry, #107). A course that offers it has a button in
 * the catalogue; it opens the website enquiry form in the in-app browser, logged in as the app account.
 *
 * After sending, the website shows a confirmation with the enquiry reference. The browser stays open there so the learner
 * sees it. "Browse courses" on that page (or closing the browser) returns to the app, which repeats the reference.
 */

/** Path of the website enquiry form. */
const ENQUIRY_PATH = 'local/irclass_corpenquiry/index.php';

/** Reads the reference shown on the confirmation page, empty on any other page. */
const REFERENCE_SCRIPT = `(function() {
    var el = document.querySelector('.irclass-corpenq-reference');
    return el ? el.textContent.trim() : '';
})()`;

/**
 * Open the Corporate / Bulk Enquiry form of a course.
 *
 * @param courseId Course ID.
 */
export async function coreIrclassOpenCorporateEnquiry(courseId: number): Promise<void> {
    const site = CoreSites.getRequiredCurrentSite();
    const url = CoreUrl.addParamsToUrl(CorePath.concatenatePaths(site.getURL(), ENQUIRY_PATH), { courseid: courseId });

    const browser = await coreIrclassOpenCommercePage(url);
    let reference = '';

    const loadStop = browser.on('loadstop').subscribe(async (event) => {
        if (reference || !event.url?.includes(ENQUIRY_PATH) || !CoreUrl.extractUrlParams(event.url).sent) {
            return;
        }

        const result = await CorePromiseUtils.ignoreErrors(browser.executeScript({ code: REFERENCE_SCRIPT }));
        reference = String(result?.[0] ?? '');
    });

    const loadStart = browser.on('loadstart').subscribe((event) => {
        // Sent, and the learner left the confirmation (for example "Browse courses"): back to the app's catalogue.
        if (reference && event.url && !event.url.includes(ENQUIRY_PATH)) {
            browser.close();
        }
    });

    const exit = browser.on('exit').subscribe(() => {
        loadStop.unsubscribe();
        loadStart.unsubscribe();
        exit.unsubscribe();

        if (reference) {
            CoreAlerts.show({
                header: Translate.instant('addon.irclasscatalog.corpenquirysenttitle'),
                message: Translate.instant('addon.irclasscatalog.corpenquirysent', { $a: reference }),
            });
        }
    });
}
