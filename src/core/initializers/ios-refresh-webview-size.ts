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

import { CorePlatform } from '@services/platform';
import { StatusBar } from '@singletons';

/**
 * On iOS, logging out and switching accounts reload the app page when the site has site plugins. On a fresh start the status
 * bar plugin resizes the web view after the page loads and iOS recalculates the page size, but after a reload the web view
 * frame doesn't change, so the page keeps a shorter size (42 points shorter on an iPhone 16 Pro) and leaves an empty space
 * under the bottom tabs.
 * Make the status bar plugin resize the web view once after the page loads, like on a fresh start.
 */
export default function(): void {
    if (!CorePlatform.isIOS()) {
        return;
    }

    // Don't block the app start.
    refreshWebViewSize();
}

/**
 * Change the status bar overlay and set it back, each change makes the plugin set the web view frame again.
 */
async function refreshWebViewSize(): Promise<void> {
    await CorePlatform.ready();

    // The overlay is off (StatusBarOverlaysWebView in config.xml). Wait between both changes so iOS applies the first one.
    StatusBar.overlaysWebView(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    StatusBar.overlaysWebView(false);
}
