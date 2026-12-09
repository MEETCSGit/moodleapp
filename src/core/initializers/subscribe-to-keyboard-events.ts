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
        clearStaleKeyboardHeightOnNavigation();
    }
}

/**
 * On iOS the keyboard plugin sets --keyboard-height with a delay after the keyboard starts to open. If the keyboard opens and
 * closes quickly while leaving a page (e.g. going back from the login form), a height can be left behind and the app is
 * drawn shorter, leaving an empty space under the bottom tabs. After each navigation, clear it if nothing can be typed in.
 */
function clearStaleKeyboardHeightOnNavigation(): void {
    let timeout: number | undefined;

    Router.events.pipe(filter(event => event instanceof NavigationEnd)).subscribe(() => {
        clearTimeout(timeout);

        // Wait for the plugin's delayed update (keyboard animation duration + 0.2 seconds).
        timeout = window.setTimeout(() => {
            const focused = document.activeElement;
            const canType = !!focused &&
                focused.matches('input, textarea, select, iframe, [contenteditable]:not([contenteditable="false"])');
            const height = document.documentElement.style.getPropertyValue('--keyboard-height');

            if (!canType && height && height !== '0px') {
                document.documentElement.style.setProperty('--keyboard-height', '0px');
            }
        }, 1000);
    });
}
