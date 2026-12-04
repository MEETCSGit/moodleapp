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

import { AlertButton } from '@ionic/angular';
import { CoreNavigator } from '@services/navigator';
import { CoreSites } from '@services/sites';
import { CoreEvents } from '@static/events';
import { CorePath } from '@static/path';
import { CoreUrl, CoreUrlPartNames } from '@static/url';
import { Translate } from '@singletons';
import { CoreSite } from '@classes/sites/site';
import { coreIrclassOpenCommercePage } from './commerce-browser';

/**
 * IRClass: a course mapped to a registration form (local_irclass_registration) opens only after the learner submitted
 * the form. The website sends the learner to the form; the app only gets an error from the site:
 * - core_course_get_contents (and other course web services) wrap it: errorcode errorcoursecontextnotvalid, message
 *   "You cannot execute functions in the course context (course id:18). The context error message was: Your registration
 *   form for ... is saved as a draft. Please complete and submit it to open the course."
 * - Web services that check the course directly: errorcode prerequisite_missing or prerequisite_draft, with only the
 *   friendly message (no course id).
 *
 * Instead of the technical error, the app shows the friendly message with a button to the form (in the in-app browser,
 * logged in as the app user). When that browser closes, the course page reloads, so the course opens once the form is
 * submitted.
 */

/** Event triggered when the registration form browser is closed. Data: { courseId?: number }. */
export const CORE_IRCLASS_REGISTRATION_FORM_CLOSED = 'core_irclass_registration_form_closed';

/** Error codes of the site plugin when the form is missing or only saved as a draft. */
const FORM_ERROR_CODES = ['prerequisite_missing', 'prerequisite_draft'];

/** Error code of the course web services when the course context could not be used (the reason is in the message). */
const COURSE_CONTEXT_ERROR_CODE = 'errorcoursecontextnotvalid';

/**
 * Registration form needed to open a course.
 */
export type CoreIrclassRegistrationRequired = {
    message: string; // Message from the site, for example "Your registration form for X is saved as a draft...".
    courseId?: number; // Course of the form, undefined when unknown (the learner's registrations page is opened then).
};

/**
 * Check whether an error means that a registration form must be completed to open a course.
 *
 * @param error Error.
 * @returns Form details, undefined for any other error.
 */
export function coreIrclassGetRegistrationRequired(error: unknown): CoreIrclassRegistrationRequired | undefined {
    if (!error || typeof error !== 'object' || !('errorcode' in error) || typeof error.errorcode !== 'string') {
        return;
    }
    const message = 'message' in error && typeof error.message === 'string' ? error.message : '';

    if (FORM_ERROR_CODES.includes(error.errorcode)) {
        return { message, courseId: getRouteCourseId() };
    }

    if (error.errorcode !== COURSE_CONTEXT_ERROR_CODE) {
        return;
    }

    // "... (course id:18). The context error message was: <reason>": keep the reason only. Only the missing and draft
    // reasons mention the registration form (the invalid record one says "registration record" and needs support).
    const courseId = Number(message.match(/\(course id:\s*(\d+)\)/)?.[1]) || undefined;
    const reason = message.replace(/^[\s\S]*?\(course id:\s*\d+\)\.?\s*[^:]*:\s*/, '').trim();
    if (!courseId || !reason || reason === message || !/registration form/i.test(reason)) {
        return;
    }

    return { message: reason, courseId };
}

/**
 * Alert to show instead of the error: the site's message and a button to the form.
 *
 * @param registration Form details.
 * @param onCancel Called on Cancel, for example to leave a course page that shows nothing without the form. The alert
 *                 then only closes with its buttons.
 * @returns Alert header, message and buttons.
 */
export function coreIrclassRegistrationRequiredAlert(
    registration: CoreIrclassRegistrationRequired,
    onCancel?: () => void,
): { header: string; message: string; buttons: AlertButton[]; backdropDismiss: boolean } {
    return {
        header: Translate.instant('core.irclassregistrationrequired'),
        message: registration.message,
        backdropDismiss: !onCancel,
        buttons: [
            {
                text: Translate.instant('core.cancel'),
                role: 'cancel',
                handler: onCancel,
            },
            {
                text: Translate.instant('core.irclassopenregistrationform'),
                handler: (): void => {
                    openRegistrationForm(registration.courseId);
                },
            },
        ],
    };
}

/**
 * Open the registration form of a course (or the learner's registrations when the course is unknown) in the in-app
 * browser. When it closes, the course page reloads.
 *
 * @param courseId Course ID.
 */
async function openRegistrationForm(courseId?: number): Promise<void> {
    const site = CoreSites.getCurrentSite();
    if (!site) {
        return;
    }
    const siteId = site.getId();
    const url = courseId
        ? CoreUrl.addParamsToUrl(CorePath.concatenatePaths(site.getURL(), 'local/irclass_registration/register.php'), {
            courseid: courseId,
        })
        : CorePath.concatenatePaths(site.getURL(), 'local/irclass_registration/my.php');

    const browser = await coreIrclassOpenCommercePage(url);

    // After the form is submitted the website opens the course: close the browser instead, the app reloads and opens the
    // course itself (#153, the learner stayed on the website course page).
    const loadStart = browser.on('loadstart').subscribe((event) => {
        if (event.url && isCoursePage(site, event.url, courseId)) {
            browser.close();
        }
    });
    const exit = browser.on('exit').subscribe(() => {
        loadStart.unsubscribe();
        exit.unsubscribe();
        CoreEvents.trigger(CORE_IRCLASS_REGISTRATION_FORM_CLOSED, { courseId }, siteId);
    });
}

/**
 * Whether a URL is the website page of a course.
 *
 * @param site Site.
 * @param url URL.
 * @param courseId Course ID, undefined for any course.
 * @returns Whether it is.
 */
function isCoursePage(site: CoreSite, url: string, courseId?: number): boolean {
    if (!site.containsUrl(url)) {
        return false;
    }

    const path = CoreUrl.removeUrlParts(url, [CoreUrlPartNames.Protocol, CoreUrlPartNames.Query, CoreUrlPartNames.Fragment]);
    const pageCourseId = Number(CoreUrl.extractUrlParams(url).id);

    return path.endsWith('/course/view.php') && !!pageCourseId && (!courseId || pageCourseId === courseId);
}

/**
 * Course of the page being shown (the error came from it), when the error itself doesn't say.
 *
 * @returns Course ID, undefined when unknown.
 */
function getRouteCourseId(): number | undefined {
    return CoreNavigator.getRouteNumberParam('courseId') ??
        CoreNavigator.getRouteParam<{ id?: number }>('course')?.id ??
        undefined;
}

declare module '@static/events' {

    /**
     * Augment CoreEventsData interface with events specific to this file.
     *
     * @see https://www.typescriptlang.org/docs/handbook/declaration-merging.html#module-augmentation
     */
    export interface CoreEventsData {
        [CORE_IRCLASS_REGISTRATION_FORM_CLOSED]: { courseId?: number };
    }

}
