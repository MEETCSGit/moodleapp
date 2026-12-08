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

import { CoreCacheUpdateFrequency } from '@/core/constants';
import { CoreSiteWSPreSets } from '@classes/sites/authenticated-site';
import { CoreFileHelper } from '@services/file-helper';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreSites } from '@services/sites';
import { CoreMimetype } from '@static/mimetype';
import { coreIrclassDownloadPdf } from './pdf-download';

/**
 * IRClass: the course document (site plugin local_irclass_coursedoc). One file per course, for example a brochure, shown
 * where the course setting "Show document in" says: Public Catalogue (catalogue card), Inside Course (course page), Both,
 * or Do Not Display. The catalogue gets it with the catalogue data; the course page asks
 * local_irclass_coursedoc_get_course_document, which applies the website's course navigation rule.
 */

/** Web service of the course page document. */
const WS_GET_DOCUMENT = 'local_irclass_coursedoc_get_course_document';

/** Component used to keep downloaded documents in the app storage. */
const COMPONENT = 'CoreIrclassCourseDocument';

/**
 * A course document.
 */
export type CoreIrclassCourseDocument = {
    url: string; // File on the site (pluginfile).
    label: string; // Link text, the site setting ("Download Course Document").
    filename: string;
    filesize?: number;
    mimetype?: string;
    timemodified?: number;
};

/**
 * Get the document shown inside a course, if any.
 *
 * @param courseId Course ID.
 * @returns The document, undefined when none is shown (or the site does not have the web service).
 */
export async function coreIrclassGetCourseDocument(courseId: number): Promise<CoreIrclassCourseDocument | undefined> {
    const site = CoreSites.getCurrentSite();
    if (!site?.wsAvailable(WS_GET_DOCUMENT)) {
        return;
    }

    const preSets: CoreSiteWSPreSets = {
        cacheKey: getCacheKey(courseId),
        updateFrequency: CoreCacheUpdateFrequency.OFTEN,
    };

    try {
        const result = await site.read<GetCourseDocumentResult>(WS_GET_DOCUMENT, { courseid: courseId }, preSets);
        if (!result.hasdocument || !result.url) {
            return;
        }

        return {
            url: result.url,
            label: result.label ?? '',
            filename: result.filename ?? '',
            filesize: result.filesize,
            mimetype: result.mimetype,
            timemodified: result.timemodified,
        };
    } catch {
        // No link rather than an error on the course page.
        return;
    }
}

/**
 * Invalidate the course page document, so a refresh shows a changed document or location.
 *
 * @param courseId Course ID.
 */
export async function coreIrclassInvalidateCourseDocument(courseId: number): Promise<void> {
    await CoreSites.getCurrentSite()?.invalidateWsCacheForKey(getCacheKey(courseId));
}

/**
 * Open a course document: a PDF is saved like certificates (Android Downloads, iOS preview with Save to Files), any other
 * file type is downloaded and opened with the phone's app for it (the website also downloads other types).
 *
 * @param document Document.
 * @param courseId Course ID, to keep the downloaded file with the course.
 */
export async function coreIrclassOpenCourseDocument(document: CoreIrclassCourseDocument, courseId: number): Promise<void> {
    const extension = CoreMimetype.getFileExtension(document.filename);
    const mimetype = document.mimetype || (extension ? CoreMimetype.getMimeType(extension) : '') || '';

    if (mimetype === 'application/pdf') {
        await coreIrclassDownloadPdf({
            fileUrl: document.url,
            fileName: document.filename,
            component: COMPONENT,
            componentId: courseId,
            timemodified: document.timemodified,
            savedMessage: 'core.irclasscoursedocsaved',
            permissionMessage: 'core.irclasscoursedocpermission',
        });

        return;
    }

    try {
        await CoreFileHelper.downloadAndOpenFile(
            { fileurl: document.url, filename: document.filename, mimetype, timemodified: document.timemodified ?? 0 },
            COMPONENT,
            courseId,
        );
    } catch (error) {
        CoreAlerts.showError(error);
    }
}

/**
 * Cache key of the course page document.
 *
 * @param courseId Course ID.
 * @returns Cache key.
 */
function getCacheKey(courseId: number): string {
    return `CoreIrclassCourseDocument:${courseId}`;
}

/**
 * Result of local_irclass_coursedoc_get_course_document.
 */
type GetCourseDocumentResult = {
    hasdocument: boolean;
    url?: string;
    label?: string;
    filename?: string;
    filesize?: number;
    mimetype?: string;
    timemodified?: number;
};
