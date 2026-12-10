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

/**
 * TEMPORARY, debug branch only (ios-layout-debug). Never merge.
 * Shows the values that decide the app height and the space under the bottom tabs, to find the cause of the empty space
 * under the tabs on iOS after Switch account.
 */
export default function(): void {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:calc(env(safe-area-inset-top) + 2px);left:4px;right:4px;z-index:2147483647;' +
        'pointer-events:none;background:rgba(0,0,0,.75);color:#0f0;font:11px/1.35 monospace;padding:4px 6px;' +
        'border-radius:6px;white-space:pre-wrap;';

    // Probe to read the real iOS bottom safe area.
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;visibility:hidden;pointer-events:none;' +
        'height:env(safe-area-inset-bottom);';

    // Log of the last events that can change the app size, with the web view height at that moment.
    const events: string[] = [];
    const start = Date.now();
    const log = (text: string): void => {
        const seconds = ((Date.now() - start) / 1000).toFixed(1);
        events.push(`${seconds}s ${text} win${Math.round(window.innerHeight)}`);
        if (events.length > 9) {
            events.shift();
        }
    };
    // Heights before the last page reload (logout and Switch account reload the app) and right after it.
    const previous = sessionStorage.getItem('debugLayoutBeforeReload');
    log(`boot prev ${previous ?? '-'} outer ${window.outerHeight} vv ${Math.round(window.visualViewport?.height ?? 0)}`);
    window.addEventListener('beforeunload', () => {
        sessionStorage.setItem('debugLayoutBeforeReload', `win${Math.round(window.innerHeight)} outer${window.outerHeight}`);
    });
    window.addEventListener('orientationchange', () => log('orientation'));
    window.visualViewport?.addEventListener('resize', () => log(`vvResize ${Math.round(window.visualViewport?.height ?? 0)}`));
    window.addEventListener('keyboardWillShow', (e) => log(`kbWillShow ${Reflect.get(e, 'keyboardHeight')}`));
    window.addEventListener('keyboardDidShow', (e) => log(`kbDidShow ${Reflect.get(e, 'keyboardHeight')}`));
    window.addEventListener('keyboardWillHide', () => log('kbWillHide'));
    window.addEventListener('keyboardDidHide', () => log('kbDidHide'));
    window.addEventListener('resize', () => log('resize'));
    document.addEventListener('pause', () => log('pause'));
    document.addEventListener('resume', () => log('resume'));
    let lastHash = location.hash;
    window.addEventListener('hashchange', () => {
        lastHash = location.hash;
        log(`nav ${lastHash.slice(2, 22)}`);
    });
    new MutationObserver(() => {
        const value = document.documentElement.style.getPropertyValue('--keyboard-height').trim();
        log(`kbVar ${value || '-'}`);
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });

    const px = (value: number): string => `${Math.round(value)}`;
    const rootStyle = (name: string): string => document.documentElement.style.getPropertyValue(name).trim() || '-';
    const computed = (element: Element | null, name: string): string =>
        element ? getComputedStyle(element).getPropertyValue(name).trim() || '-' : 'n/a';

    const update = (): void => {
        if (!box.isConnected) {
            document.body.appendChild(box);
            document.body.appendChild(probe);
        }

        const app = document.querySelector('ion-app');
        const appRect = app?.getBoundingClientRect();
        const bars = Array.from(document.querySelectorAll('ion-tab-bar')).filter((bar) => bar.getBoundingClientRect().height > 0);
        const bar = bars[bars.length - 1] ?? null;
        const barRect = bar?.getBoundingClientRect();
        const keyboard = Reflect.get(window, 'Keyboard') as { isVisible?: boolean } | undefined;

        box.textContent = [
            `win ${px(window.innerHeight)}  vv ${px(window.visualViewport?.height ?? 0)}` +
                ` vvTop ${px(window.visualViewport?.offsetTop ?? 0)}  html ${px(document.documentElement.clientHeight)}`,
            `app h ${appRect ? px(appRect.height) : 'n/a'} top ${appRect ? px(appRect.top) : 'n/a'}` +
                ` bottom ${appRect ? px(appRect.bottom) : 'n/a'}` +
                `  appStyleH ${app ? (app as HTMLElement).style.height || '-' : 'n/a'}`,
            `bar h ${barRect ? px(barRect.height) : 'n/a'} bottom ${barRect ? px(barRect.bottom) : 'n/a'}` +
                ` padB ${computed(bar, 'padding-bottom')}  bars ${bars.length}`,
            `kbVar ${rootStyle('--keyboard-height')}  kbBody ${computed(document.body, '--keyboard-height')}` +
                `  kbOpen ${document.body.classList.contains('keyboard-is-open')}  plugin ${keyboard?.isVisible ?? '-'}`,
            `safeB env ${px(probe.getBoundingClientRect().height)}  body ${computed(document.body, '--ion-safe-area-bottom')}` +
                `  root ${rootStyle('--ion-safe-area-bottom')}  zoom ${computed(document.documentElement, '--zoom-ratio')}`,
            `scroll doc ${px(document.scrollingElement?.scrollTop ?? 0)} body ${px(document.body.scrollTop)}` +
                `  focus ${document.activeElement?.tagName.toLowerCase() ?? '-'}  scr ${screen.height} out ${window.outerHeight}`,
            ...events,
        ].join('\n');
    };

    setInterval(update, 500);
}
