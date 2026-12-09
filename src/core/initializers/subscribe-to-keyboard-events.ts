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

import { CoreKeyboard } from '@static/keyboard';
import { NgZone, Keyboard, Router } from '@singletons';
import { CorePlatform } from '@services/platform';
import { NavigationEnd } from '@angular/router';
import { filter } from 'rxjs/operators';

/**
 * Initializes keyboard event listeners and ensures Angular zone is properly managed for change detection.
 */
export default function(): void {
    const zone = NgZone.instance;
    const keyboard = Keyboard.instance;

    // Execute callbacks in the Angular zone, so change detection doesn't stop working.
    keyboard.onKeyboardShow().subscribe(data => zone.run(() => CoreKeyboard.onKeyboardShow(data.keyboardHeight)));
    keyboard.onKeyboardHide().subscribe(() => zone.run(() => CoreKeyboard.onKeyboardHide()));
    keyboard.onKeyboardWillShow().subscribe((data) => zone.run(() => CoreKeyboard.onKeyboardWillShow(data.keyboardHeight)));
    keyboard.onKeyboardWillHide().subscribe(() => zone.run(() => CoreKeyboard.onKeyboardWillHide()));

    if (CorePlatform.isIOS()) {
        clearStaleKeyboardSpace();
    }
}

/**
 * On iOS the keyboard plugin sets --keyboard-height with a delay after the keyboard starts to open. If the keyboard opens and
 * closes quickly while leaving a page (e.g. going back from the login form in Switch account), a height can be left behind
 * and the app is drawn shorter, leaving an empty space under the bottom tabs. The keyboard can also leave the page scrolled.
 * Whenever the height changes or the page changes, check again a bit later and clear both if nothing can be typed in.
 */
function clearStaleKeyboardSpace(): void {
    const root = document.documentElement;
    let timeout: number | undefined;

    const scheduleCheck = (): void => {
        clearTimeout(timeout);

        // Wait for the plugin's delayed update (keyboard animation duration + 0.2 seconds) and for the page to settle.
        timeout = window.setTimeout(() => {
            const focused = document.activeElement;
            const canType = !!focused &&
                focused.matches('input, textarea, select, iframe, [contenteditable]:not([contenteditable="false"])');
            if (canType) {
                return;
            }

            const height = root.style.getPropertyValue('--keyboard-height').trim();
            if (height && height !== '0px') {
                root.style.setProperty('--keyboard-height', '0px');
            }

            // The app never scrolls the whole page, only its content areas.
            const scrolling = document.scrollingElement;
            if (scrolling && scrolling.scrollTop !== 0) {
                scrolling.scrollTop = 0;
            }
        }, 1000);
    };

    Router.events.pipe(filter(event => event instanceof NavigationEnd)).subscribe(scheduleCheck);

    // The plugin can set the height after the navigation has finished: check again every time it changes.
    let lastHeight = root.style.getPropertyValue('--keyboard-height').trim();
    new MutationObserver(() => {
        const height = root.style.getPropertyValue('--keyboard-height').trim();
        if (height !== lastHeight) {
            lastHeight = height;
            if (height && height !== '0px') {
                scheduleCheck();
            }
        }
    }).observe(root, { attributes: true, attributeFilter: ['style'] });
}
