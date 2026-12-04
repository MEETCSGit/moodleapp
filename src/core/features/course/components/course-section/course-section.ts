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
import {
    Component,
    Input,
    OnInit,
} from '@angular/core';
import {
    CoreCourseModuleData,
    CoreCourseSection,
} from '@features/course/services/course-helper';
import { CoreSharedModule } from '@/core/shared.module';
import { toBoolean } from '@/core/transforms/boolean';
import { CoreCourseAnyCourseData } from '@features/courses/services/courses';
import { CoreCourseViewedModulesDBRecord } from '@features/course/services/database/course';
import { sectionContentIsModule } from '@features/course/services/course';
import { CoreCourseFormatDelegate } from '@features/course/services/format-delegate';
import { CoreCourseModuleCompletionStatus } from '@features/course/constants';
import { CoreCourseModuleComponent } from '../module/module';

/**
 * Component to display course section.
 */
@Component({
    selector: 'core-course-section',
    templateUrl: 'course-section.html',
    styleUrl: 'course-section.scss',
    imports: [
        CoreSharedModule,
        CoreCourseModuleComponent,
    ],
    host: {
        '[class]': 'collapsible ? "collapsible" : "non-collapsible"',
    },
})
export class CoreCourseSectionComponent implements OnInit {

    @Input({ required: true }) course!: CoreCourseAnyCourseData; // The course to render.
    @Input({ required: true }) section!: CoreCourseSectionToDisplay;
    @Input({ transform: toBoolean }) collapsible = true; // Whether the section can be collapsed.
    @Input() lastModuleViewed?: CoreCourseViewedModulesDBRecord;
    @Input() viewedModules: Record<number, boolean> = {};

    completionStatusIncomplete = CoreCourseModuleCompletionStatus.COMPLETION_INCOMPLETE;
    highlightedName?: string; // Name to highlight.
    isModule = sectionContentIsModule;

    /**
     * @inheritdoc
     */
    ngOnInit(): void {
        this.highlightedName = this.section.highlighted && this.highlightedName === undefined
            ? CoreCourseFormatDelegate.getSectionHightlightedName(this.course)
            : undefined;
    }

    /**
     * Vector: activities of the section (also in its subsections) for the header line: "3 activities", "2 of 3 done" (with
     * a small bar) or "All done". Only activities with completion tracking for the learner count for "done".
     *
     * @returns Number of activities, tracked activities, completed tracked activities and the done percentage.
     */
    get activityStats(): { total: number; tracked: number; done: number; percent: number } {
        const modules = this.getSectionModules(this.section);
        const tracked = modules.filter((module) =>
            !!module.completiondata?.tracking && module.completiondata.istrackeduser !== false);
        const done = tracked.filter((module) =>
            module.completiondata?.state === CoreCourseModuleCompletionStatus.COMPLETION_COMPLETE ||
            module.completiondata?.state === CoreCourseModuleCompletionStatus.COMPLETION_COMPLETE_PASS).length;

        return {
            total: modules.length,
            tracked: tracked.length,
            done,
            percent: tracked.length ? Math.round(done / tracked.length * 100) : 0,
        };
    }

    /**
     * Vector: activities shown on the course page in a section and its subsections.
     *
     * @param section Section.
     * @returns Activities.
     */
    protected getSectionModules(section: CoreCourseSection): CoreCourseModuleData[] {
        return (section.contents ?? []).flatMap((item) => {
            if (!this.isModule(item)) {
                return this.getSectionModules(item);
            }

            return item.visibleoncoursepage !== 0 ? [item] : [];
        });
    }

}

export type CoreCourseSectionToDisplay = CoreCourseSection & {
    highlighted?: boolean;
    expanded?: boolean; // The aim of this property is to avoid DOM overloading.
};
