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

import { CoreFile } from '@services/file';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreLoadings } from '@services/overlays/loadings';
import { CorePlatform } from '@services/platform';
import { CoreSites } from '@services/sites';
import { CoreWS } from '@services/ws';
import { CoreOpener } from '@static/opener';
import { CorePath } from '@static/path';
import { CoreUrl } from '@static/url';
import { ActionSheetController, Translate, WebIntent } from '@singletons';
import { coreIrclassSaveToAndroidDownloads } from './pdf-download';

/**
 * IRClass: "Add to my calendar" on the app Calendar page.
 *
 * Uses Moodle's personal calendar export (Calendar > Export calendar on the website): the same events the learner sees in the
 * app calendar (own, course, group and site events), from a few days ago to the site look-ahead. The address carries the
 * learner's private calendar key (core_calendar_get_calendar_export_token), so it is never shown or copied, only handed to
 * the phone calendar.
 *
 * - Subscribe: iOS opens the webcal:// address in Apple Calendar ("Subscribe to calendar?"). Android offers it to the
 *   calendar apps that can subscribe (Android lists them when there are several); when none can, it opens the Google
 *   Calendar "add calendar from URL" page with the address filled in.
 * - Download (.ics): a one-time copy. Android saves it in Download and "View" lists the apps that can import it. iOS opens
 *   it in the system preview, with "Add All" and the Share button for other apps.
 */

const WS_EXPORT_TOKEN = 'core_calendar_get_calendar_export_token';
const GOOGLE_SUBSCRIBE_URL = 'https://calendar.google.com/calendar/r';

/**
 * Whether the site offers the calendar export to the app.
 *
 * @returns Whether it does.
 */
export function coreIrclassCalendarExportAvailable(): boolean {
    return !!CoreSites.getCurrentSite()?.wsAvailable(WS_EXPORT_TOKEN);
}

/**
 * Show the "Add to my calendar" choices, following the Calendar page filter where the site export can:
 * - a selected course: only that course's events and the site events (as the app calendar shows for a course);
 * - event type switches: the export cannot combine types, so all types are included and the sheet says so.
 *
 * @param options Options.
 * @param options.courseId Course selected in the Calendar filter, undefined for all courses.
 * @param options.courseName Name of that course, for the sheet title.
 * @param options.typesFiltered Whether some event types are switched off in the Calendar filter.
 */
export async function coreIrclassShowAddToCalendar(options: {
    courseId?: number;
    courseName?: string;
    typesFiltered?: boolean;
} = {}): Promise<void> {
    const courseId = options.courseId && options.courseId > 1 ? options.courseId : undefined;
    const notes = [Translate.instant('addon.calendar.irclassaddtomycalendarnote')];
    if (options.typesFiltered) {
        notes.push(Translate.instant(courseId
            ? 'addon.calendar.irclasstypesnotappliedcourse'
            : 'addon.calendar.irclasstypesnotapplied'));
    }

    const sheet = await ActionSheetController.create({
        header: courseId && options.courseName
            ? Translate.instant('addon.calendar.irclassaddcoursetomycalendar', { $a: options.courseName })
            : Translate.instant('addon.calendar.irclassaddtomycalendar'),
        subHeader: notes.join(' '),
        buttons: [
            {
                text: Translate.instant('addon.calendar.irclasssubscribe'),
                handler: (): void => {
                    subscribe(courseId);
                },
            },
            {
                text: Translate.instant('addon.calendar.irclassdownloadics'),
                handler: (): void => {
                    download(courseId);
                },
            },
            {
                text: Translate.instant('core.cancel'),
                role: 'cancel',
            },
        ],
    });

    await sheet.present();
}

/**
 * Get the learner's personal calendar export address. Asks the site each time, so a changed key (after a password
 * change) is picked up.
 *
 * @param courseId Only this course (and the site events), undefined for all.
 * @returns Address (https).
 */
async function getExportUrl(courseId?: number): Promise<string> {
    const site = CoreSites.getRequiredCurrentSite();
    const result = await site.read<{ token: string }>(WS_EXPORT_TOKEN, {}, { getFromCache: false, saveToCache: false });

    return CoreUrl.addParamsToUrl(CorePath.concatenatePaths(site.getURL(), 'calendar/export_execute.php'), {
        userid: site.getUserId(),
        authtoken: result.token,
        // eslint-disable-next-line @typescript-eslint/naming-convention
        preset_what: 'all',
        // The site export range (Site administration > Appearance > Calendar: days to look back and ahead for export, 5 days
        // back and 365 ahead by default). "recentupcoming" was always 5 days back and only 60 days ahead (#155, #156).
        // eslint-disable-next-line @typescript-eslint/naming-convention
        preset_time: 'custom',
        // The site keeps only this course and the site events (as the course calendar shows).
        course: courseId,
    });
}

/**
 * Get the export address, with a loading indicator and the error shown.
 *
 * @param courseId Only this course (and the site events), undefined for all.
 * @returns Address, or undefined on error.
 */
async function getExportUrlWithLoading(courseId?: number): Promise<string | undefined> {
    const modal = await CoreLoadings.show();
    try {
        return await getExportUrl(courseId);
    } catch (error) {
        CoreAlerts.showError(error, { default: Translate.instant('addon.calendar.irclassexporterror') });
    } finally {
        modal.dismiss();
    }
}

/**
 * Subscribe the phone calendar to the learner's calendar.
 *
 * @param courseId Only this course (and the site events), undefined for all.
 */
async function subscribe(courseId?: number): Promise<void> {
    const url = await getExportUrlWithLoading(courseId);
    if (!url) {
        return;
    }
    const webcalUrl = url.replace(/^https?:\/\//i, 'webcal://');

    if (CorePlatform.isAndroid()) {
        try {
            // Any calendar app that can subscribe (Android shows a chooser when there are several).
            await WebIntent.startActivity({ action: WebIntent.ACTION_VIEW, url: webcalUrl });

            // Shown when the learner comes back. Google Calendar fetches a new subscription on its own schedule (it can take
            // hours), and its Android app may not sync a calendar added by address until Sync is turned on (#155).
            CoreAlerts.show({
                header: Translate.instant('addon.calendar.irclasssubscribe'),
                message: Translate.instant('addon.calendar.irclasssubscribedandroid'),
            });

            return;
        } catch {
            // No app on the phone can subscribe: use the Google Calendar website, which syncs to the phone.
        }

        await CoreOpener.openInBrowser(
            CoreUrl.addParamsToUrl(GOOGLE_SUBSCRIBE_URL, { cid: webcalUrl }),
            { showBrowserWarning: false },
        );

        return;
    }

    if (CorePlatform.isIOS()) {
        // Apple Calendar shows "Subscribe to calendar?".
        window.open(webcalUrl, '_system');

        return;
    }

    // Browser (development preview): nothing can subscribe, open the calendar file.
    window.open(url, '_blank');
}

/**
 * Download the learner's calendar as an .ics file (a one-time copy).
 *
 * @param courseId Only this course (and the site events), undefined for all.
 */
async function download(courseId?: number): Promise<void> {
    const url = await getExportUrlWithLoading(courseId);
    if (!url) {
        return;
    }

    if (!CorePlatform.isMobile()) {
        // Browser (development preview): the site sends the file as a download.
        window.open(url, '_blank');

        return;
    }

    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
    const fileName = `irclass-calendar-${courseId ? `course${courseId}-` : ''}${day}.ics`;
    let localPath: string;
    const modal = await CoreLoadings.show('core.downloading', true);
    try {
        const siteFolder = CoreFile.getSiteFolder(CoreSites.getRequiredCurrentSite().getId());
        const path = CorePath.concatenatePaths(siteFolder, `irclass/${fileName}`);
        const entry = await CoreWS.downloadFile(url, path);
        localPath = CoreFile.getFileEntryURL(entry);
        const content = await readCalendar(path);

        // The site export starts 5 days ago (recentupcoming). The copy holds today's and later events only, the same on
        // Android and iOS: drop the events that ended before today 00:00 on the phone.
        const fromToday = coreIrclassRemoveEventsBefore(content, todayStart());
        if (fromToday !== content) {
            await CoreFile.writeFile(path, fromToday);
        }
    } catch (error) {
        CoreAlerts.showError(error, { default: Translate.instant('addon.calendar.irclassexporterror') });

        return;
    } finally {
        modal.dismiss();
    }

    if (CorePlatform.isIOS()) {
        // System preview: "Add All" adds the events to Apple Calendar, Share offers other apps.
        try {
            await CoreOpener.openFile(localPath);
        } catch (error) {
            CoreAlerts.showError(error);
        }

        return;
    }

    await coreIrclassSaveToAndroidDownloads({
        localPath,
        fileName,
        mimeType: 'text/calendar',
        savedMessage: 'addon.calendar.irclasscalendarsaved',
        permissionMessage: 'addon.calendar.irclassstoragepermission',
    });
}

/**
 * Read the downloaded file and make sure it is a calendar: when export is turned off or the key is wrong, the site answers
 * with a short text instead ("no export", "Invalid authentication").
 *
 * @param path Downloaded file, relative to the app storage.
 * @returns File content.
 */
async function readCalendar(path: string): Promise<string> {
    const content = await CoreFile.readFile(path);
    if (typeof content !== 'string' || !content.trimStart().startsWith('BEGIN:VCALENDAR')) {
        throw new Error(Translate.instant('addon.calendar.irclassexporterror'));
    }

    return content;
}

/**
 * Start of today (00:00) on the phone's clock.
 *
 * @returns Date.
 */
function todayStart(): Date {
    const now = new Date();

    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * Remove from an iCalendar file the events that ended before a time. An event without an end counts as ending when it
 * starts; an event whose dates can't be read is kept.
 *
 * @param ics iCalendar file content.
 * @param from Keep the events ending at or after this time.
 * @returns File content without the earlier events.
 */
export function coreIrclassRemoveEventsBefore(ics: string, from: Date): string {
    return ics.replace(/BEGIN:VEVENT\r?\n[\s\S]*?END:VEVENT(\r?\n)?/g, (event) => {
        const end = icsDate(event, 'DTEND') ?? icsDate(event, 'DTSTART');

        return end !== undefined && end < from.getTime() ? '' : event;
    });
}

/**
 * Read a date property of an iCalendar event: UTC (20261203T103000Z), local time (20261203T103000) or a whole day
 * (20261203, local midnight).
 *
 * @param event Event text (BEGIN:VEVENT ... END:VEVENT).
 * @param property DTSTART or DTEND.
 * @returns Time in milliseconds, undefined when missing or not readable.
 */
function icsDate(event: string, property: 'DTSTART' | 'DTEND'): number | undefined {
    // PROPERTY, optional parameters (;TZID=... or ;VALUE=DATE), then the date and the optional time and UTC "Z".
    const pattern = `^${property}(?:;[^:\\r\\n]*)?:(\\d{4})(\\d{2})(\\d{2})(?:T(\\d{2})(\\d{2})(\\d{2})(Z)?)?`;
    const match = event.match(new RegExp(pattern, 'm'));
    if (!match) {
        return;
    }
    const [year, month, day, hour, minute, second] = match.slice(1, 7).map((part) => Number(part ?? 0));
    const time = match[7]
        ? Date.UTC(year, month - 1, day, hour, minute, second)
        : new Date(year, month - 1, day, hour, minute, second).getTime();

    return isNaN(time) ? undefined : time;
}
