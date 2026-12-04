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

import { CoreCourse } from '@features/course/services/course';
import { CoreNetwork } from '@services/network';
import { CoreWSError } from '@classes/errors/wserror';
import { coreIrclassGetRegistrationRequired } from './registration-prerequisite';

/**
 * IRClass (#153): ask the site whether a course waits for the learner's registration form (see
 * registration-prerequisite.ts), with a small request (no modules, never from the cache).
 *
 * Needed because the app does not ask the site in two places:
 * - The course contents are cached for a long time: a course opened before a form was mapped to it opened from the cache.
 * - The enrolled course list (core_enrol_get_users_courses) silently leaves out the courses the learner cannot open, so a
 *   bought course waiting for its form looked "not enrolled" and showed "Buy this course".
 *
 * Kept apart from registration-prerequisite.ts, which is used by the core alerts (no course service there).
 *
 * @param courseId Course ID.
 * @returns The site error when the form is needed, undefined when the course opens, offline or any other error.
 */
export async function coreIrclassCheckRegistrationForm(courseId: number): Promise<CoreWSError | undefined> {
    if (!CoreNetwork.isOnline()) {
        return; // Offline: the site asks for the form once online.
    }

    try {
        await CoreCourse.getSections(courseId, true, true, {
            getFromCache: false,
            saveToCache: false,
            emergencyCache: false,
        });
    } catch (error) {
        if (error instanceof CoreWSError && coreIrclassGetRegistrationRequired(error)) {
            return error;
        }
    }
}
