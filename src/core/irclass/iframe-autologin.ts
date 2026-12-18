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
import { CorePlatform } from '@services/platform';
import { CoreTime } from '@static/time';
import { CoreUrl } from '@static/url';
import { CoreWait } from '@static/wait';

/**
 * Get the auto-login URL for a site page shown in an iframe, waiting for a key on iOS if one was given recently.
 *
 * The site gives one key per user every few minutes (autologinmintimebetweenreq). Android keeps the website login from
 * an earlier key, so loading the page as it is works. iOS does not keep it unless the user allows cross-website tracking,
 * so the page would show the login form. On iOS, wait until a new key can be asked for instead.
 *
 * @param site Current site.
 * @param url Site page URL.
 * @param isCancelled Whether the caller no longer needs the URL (page closed or source changed).
 * @returns Auto-login URL, or the same URL if no key could be got.
 */
export async function coreIrclassGetIframeAutoLoginUrl(
    site: CoreSite,
    url: string,
    isCancelled: () => boolean,
): Promise<string> {
    let autoLoginUrl = await site.getAutoLoginUrl(url, false);

    if (
        autoLoginUrl !== url ||
        !CorePlatform.isIOS() ||
        !site.getPrivateToken() ||
        CoreUrl.isTokenPluginFileUrl(url) ||
        CoreUrl.isRefererScriptUrl(url, site.getURL())
    ) {
        return autoLoginUrl;
    }

    // A key was given recently. The app knows when only if it asked for it in this session; otherwise wait the full time.
    const minTime = await site.getAutoLoginMinTimeBetweenRequests();
    const last = site.getLastAutoLoginTime();
    const now = CoreTime.timestamp();
    const deadline = (last > 0 ? Math.min(last + minTime, now + minTime) : now + minTime) + 2;

    while (autoLoginUrl === url && CoreTime.timestamp() < deadline + 30 && !isCancelled()) {
        await CoreWait.wait(Math.min(10, Math.max(deadline - CoreTime.timestamp(), 1)) * 1000);
        if (isCancelled()) {
            break;
        }
        autoLoginUrl = await site.getAutoLoginUrl(url, false);
    }

    return autoLoginUrl;
}
