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

import { Component, Input, OnChanges } from '@angular/core';
import { CoreSharedModule } from '@/core/shared.module';
import { CoreMimetype } from '@static/mimetype';
import { CoreText } from '@static/text';
import {
    CoreIrclassCourseDocument,
    coreIrclassGetCourseDocument,
    coreIrclassInvalidateCourseDocument,
    coreIrclassOpenCourseDocument,
} from '../course-document';

/**
 * IRClass: card at the top of the course page with the course document (Inside Course or Both). Shows nothing when the
 * course has no document for the user.
 */
@Component({
    selector: 'core-irclass-course-document',
    templateUrl: 'course-document.html',
    styleUrl: 'course-document.scss',
    imports: [CoreSharedModule],
})
export class CoreIrclassCourseDocumentComponent implements OnChanges {

    @Input({ required: true }) courseId!: number;

    document?: CoreIrclassCourseDocument;
    details = ''; // "PDF · 1.2 MB".
    icon = 'fas-file-pdf';
    opening = false;

    /**
     * @inheritdoc
     */
    ngOnChanges(): void {
        this.load();
    }

    /**
     * Load the document again from the site (pull to refresh on the course page).
     */
    async refresh(): Promise<void> {
        await coreIrclassInvalidateCourseDocument(this.courseId);
        await this.load();
    }

    /**
     * Open the document.
     */
    async open(): Promise<void> {
        if (!this.document || this.opening) {
            return;
        }

        this.opening = true;
        try {
            await coreIrclassOpenCourseDocument(this.document, this.courseId);
        } finally {
            this.opening = false;
        }
    }

    /**
     * Load the document.
     */
    protected async load(): Promise<void> {
        if (!this.courseId) {
            return;
        }

        const document = await coreIrclassGetCourseDocument(this.courseId);
        this.document = document;
        if (!document) {
            return;
        }

        const extension = CoreMimetype.getFileExtension(document.filename);
        const isPdf = document.mimetype === 'application/pdf' || extension === 'pdf';
        this.icon = isPdf ? 'fas-file-pdf' : 'fas-file-lines';
        this.details = [
            extension?.toUpperCase(),
            document.filesize ? CoreText.bytesToSize(document.filesize, 1) : undefined,
        ].filter((part) => !!part).join(' · ');
    }

}
