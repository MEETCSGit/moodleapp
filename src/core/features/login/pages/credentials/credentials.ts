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

import { Component, OnInit, OnDestroy, ElementRef, inject, viewChild } from '@angular/core';
import { FormBuilder, FormGroup, Validators } from '@angular/forms';
import { Subscription } from 'rxjs';
import { debounceTime } from 'rxjs/operators';

import { CoreSSO } from '@static/sso';
import { CoreNetwork } from '@services/network';
import { CoreSiteCheckResponse, CoreSites } from '@services/sites';
import { CoreLoginHelper } from '@features/login/services/login-helper';
import { Translate } from '@singletons';
import { CoreSitePublicConfigResponse, CoreUnauthenticatedSite } from '@classes/sites/unauthenticated-site';
import { CoreEventObserver, CoreEvents } from '@static/events';
import { CoreNavigator } from '@services/navigator';
import { CoreForms } from '@static/form';
import { CoreUserSupport } from '@features/user/services/support';
import { CoreUserSupportConfig } from '@features/user/classes/support/support-config';
import { CoreUserGuestSupportConfig } from '@features/user/classes/support/guest-support-config';
import { SafeHtml } from '@angular/platform-browser';
import { CorePlatform } from '@services/platform';
import { CoreSitesFactory } from '@services/sites-factory';
import {
    ALWAYS_SHOW_LOGIN_FORM_CHANGED,
    EMAIL_SIGNUP_FEATURE_NAME,
    FORGOTTEN_PASSWORD_FEATURE_NAME,
} from '@features/login/constants';
import { CoreCustomURLSchemes } from '@services/urlschemes';
import { CoreSiteError } from '@classes/errors/siteerror';
import { CoreKeyboard } from '@static/keyboard';
import { CoreLoadings } from '@services/overlays/loadings';
import { CoreAlerts } from '@services/overlays/alerts';
import { CoreOpener } from '@static/opener';
import { CorePath } from '@static/path';
import { CoreUrl, CoreUrlPartNames } from '@static/url';
import { CoreConstants } from '@/core/constants';
import { CoreLoginMethodsComponent } from '../../components/login-methods/login-methods';
import { CoreLoginExceededAttemptsComponent } from '../../components/exceeded-attempts/exceeded-attempts';
import { CoreSiteLogoComponent } from '../../../../components/site-logo/site-logo';
import { CoreSharedModule } from '@/core/shared.module';
import clientConfig from '@/../client.config.json';

/**
 * Page to enter the user credentials.
 */
@Component({
    selector: 'page-core-login-credentials',
    templateUrl: 'credentials.html',
    styleUrl: '../../login.scss',
    imports: [
        CoreSharedModule,
        CoreSiteLogoComponent,
        CoreLoginExceededAttemptsComponent,
        CoreLoginMethodsComponent,
    ],
})
export default class CoreLoginCredentialsPage implements OnInit, OnDestroy {

    readonly formElement = viewChild<ElementRef<HTMLFormElement>>('credentialsForm');

    credForm!: FormGroup;
    site!: CoreUnauthenticatedSite;
    authInstructions?: string;
    canSignup?: boolean;
    pageLoaded = false;
    isBrowserSSO = false;
    showForgottenPassword = true;
    loginAttempts = 0;
    supportConfig?: CoreUserSupportConfig;
    exceededAttemptsHTML?: SafeHtml | string | null;
    siteConfig?: CoreSitePublicConfigResponse;
    siteCheckError = '';
    displaySiteUrl = false;
    showLoginForm = true;
    // Login page texts from client.config.json. Every key is optional; the template falls back to the default strings.
    loginTexts: Partial<Record<CoreLoginPageTextKey, string>> = clientConfig.login_page_customisation ?? {};
    loginFormForgotPasswordLabel = this.loginTexts.forgot_password_label;
    siteUrlToShow = this.loginTexts.site_url_to_show;

    protected siteCheck?: CoreSiteCheckResponse;
    protected eventThrown = false;
    protected viewLeft = false;
    protected siteId?: string;
    protected urlToOpen?: string;
    protected valueChangeSubscription?: Subscription;
    protected alwaysShowLoginFormObserver?: CoreEventObserver;
    protected loginObserver?: CoreEventObserver;
    protected signupReminder?: HTMLIonAlertElement;
    protected fb = inject(FormBuilder);

    constructor() {
        // Listen to LOGIN event to determine if login was successful, since the login can be done using QR, SSO, etc.
        this.loginObserver = CoreEvents.on(CoreEvents.LOGIN, ({ siteId }) => {
            this.siteId = siteId;
            // The learner confirmed their email and the website logged them in to the app: the reminder is not needed.
            this.dismissSignupReminder();
        });
    }

    /**
     * Close the "confirm your email" reminder if it is still open.
     */
    protected dismissSignupReminder(): void {
        this.signupReminder?.dismiss();
        this.signupReminder = undefined;
    }

    /**
     * @inheritdoc
     */
    async ngOnInit(): Promise<void> {
        try {
            this.siteCheck = CoreNavigator.getRouteParam<CoreSiteCheckResponse>('siteCheck');

            const siteUrl = this.siteCheck?.siteUrl || CoreNavigator.getRequiredRouteParam<string>('siteUrl');
            if (this.siteCheck?.config) {
                this.siteConfig = this.siteCheck.config;
            }

            this.site = CoreSitesFactory.makeUnauthenticatedSite(siteUrl, this.siteConfig);
            this.urlToOpen = CoreNavigator.getRouteParam('urlToOpen');
            this.supportConfig = this.siteConfig && new CoreUserGuestSupportConfig(this.site, this.siteConfig);
            this.displaySiteUrl = this.site.shouldDisplayInformativeLinks();
        } catch (error) {
            CoreAlerts.showError(error);

            return CoreNavigator.back();
        }

        this.credForm = this.fb.group({
            username: [CoreNavigator.getRouteParam<string>('username') || '', Validators.required],
            password: ['', Validators.required],
        });

        await this.checkSite();

        if (this.isBrowserSSO && CoreLoginHelper.shouldSkipCredentialsScreenOnSSO()) {
            const launchedWithTokenURL = await CoreCustomURLSchemes.appLaunchedWithTokenURL();
            if (!launchedWithTokenURL) {
                this.openBrowserSSO();
            }
        }

        if (CorePlatform.isIOS() && !this.isBrowserSSO) {
            // Make iOS auto-fill work. The field that isn't focused doesn't get updated, do it manually.
            // Debounce it to prevent triggering this function too often when the user is typing.
            this.valueChangeSubscription = this.credForm.valueChanges.pipe(debounceTime(1000)).subscribe((changes) => {
                const formElement = this.formElement();
                if (!formElement || !formElement.nativeElement) {
                    return;
                }

                const usernameInput = formElement.nativeElement.querySelector<HTMLInputElement>('input[name="username"]');
                const passwordInput = formElement.nativeElement.querySelector<HTMLInputElement>('input[name="password"]');
                const usernameValue = usernameInput?.value;
                const passwordValue = passwordInput?.value;

                if (usernameValue !== undefined && usernameValue !== changes.username) {
                    this.credForm.get('username')?.setValue(usernameValue);
                }
                if (passwordValue !== undefined && passwordValue !== changes.password) {
                    this.credForm.get('password')?.setValue(passwordValue);
                }
            });
        }

        this.alwaysShowLoginFormObserver = CoreEvents.on(ALWAYS_SHOW_LOGIN_FORM_CHANGED, async () => {
            this.showLoginForm = await CoreLoginHelper.shouldShowLoginForm(this.siteConfig);
        });
    }

    /**
     * Show help modal.
     */
    showHelp(): void {
        CoreUserSupport.showHelp(
            Translate.instant('core.login.credentialshelp'),
            Translate.instant('core.login.credentialssupportsubject'),
            this.supportConfig,
        );
    }

    /**
     * Get site config and check if it requires SSO login.
     * This should be used only if a fixed URL is set, otherwise this check is already performed in CoreLoginSitePage.
     *
     * @returns Promise resolved when done.
     */
    async checkSite(): Promise<void> {
        this.pageLoaded = false;

        // If the site is configured with http:// protocol we force that one, otherwise we use default mode.
        const protocol = this.site.siteUrl.startsWith('http://') ? 'http://' : undefined;

        try {
            if (!this.siteCheck) {
                this.siteCheck = await CoreSites.checkSite(this.site.siteUrl, protocol, 'Credentials page');
                this.siteCheck.config && this.site.setPublicConfig(this.siteCheck.config);
            }

            this.site.setURL(this.siteCheck.siteUrl);
            this.siteConfig = this.siteCheck.config;
            this.supportConfig = this.siteConfig && new CoreUserGuestSupportConfig(this.site, this.siteConfig);

            await this.treatSiteConfig();

            this.siteCheckError = '';

            // Check if user needs to authenticate in a browser.
            this.isBrowserSSO = CoreLoginHelper.isSSOLoginNeeded(this.siteCheck.code);
        } catch (error) {
            const alert = await CoreAlerts.showError(error);

            this.siteCheckError =
                (typeof alert?.message === 'object' ? alert.message.value : alert?.message) || 'Error loading site';
        } finally {
            this.pageLoaded = true;
        }
    }

    /**
     * Treat the site configuration (if it exists).
     */
    protected async treatSiteConfig(): Promise<void> {
        this.showLoginForm = await CoreLoginHelper.shouldShowLoginForm(this.siteConfig);

        if (!this.siteConfig) {
            this.authInstructions = undefined;
            this.canSignup = false;

            return;
        }

        this.canSignup = this.siteConfig.registerauth === 'email' && !this.site.isFeatureDisabled(EMAIL_SIGNUP_FEATURE_NAME);
        this.showForgottenPassword = !this.site.isFeatureDisabled(FORGOTTEN_PASSWORD_FEATURE_NAME);
        this.exceededAttemptsHTML = CoreLoginHelper.buildExceededAttemptsHTML(
            !!this.supportConfig?.canContactSupport(),
            this.showForgottenPassword,
        );
        this.authInstructions = this.siteConfig.authinstructions ||
            (this.canSignup ? Translate.instant('core.login.loginsteps') : '');

        if (!this.eventThrown && !this.viewLeft) {
            this.eventThrown = true;
            CoreEvents.trigger(CoreEvents.LOGIN_SITE_CHECKED, { config: this.siteConfig });
        }
    }

    /**
     * Tries to authenticate the user using the browser.
     *
     * @param e Event.
     * @returns Promise resolved when done.
     */
    async openBrowserSSO(e?: Event): Promise<void> {
        e?.preventDefault();
        e?.stopPropagation();

        // Check that there's no SSO authentication ongoing and the view hasn't changed.
        if (CoreSSO.isSSOAuthenticationOngoing() || this.viewLeft || !this.siteCheck) {
            return;
        }

        CoreLoginHelper.openBrowserForSSOLogin(
            this.siteCheck.siteUrl,
            this.siteCheck.code,
            {
                service: this.siteCheck.service,
                launchUrl: this.siteCheck.config?.launchurl,
            },
        );
    }

    /**
     * Tries to authenticate the user.
     *
     * @param e Event.
     * @returns Promise resolved when done.
     */
    async login(e?: Event): Promise<void> {
        e?.preventDefault();
        e?.stopPropagation();

        CoreKeyboard.close();

        // Get input data.
        const siteUrl = this.site.getURL();
        const username = this.credForm.value.username;
        const password = this.credForm.value.password;

        // IRClass: show "required" under every empty field and focus the first one, instead of a popup.
        const emptyFields = (['username', 'password'] as const).filter((name) => !this.credForm.value[name]);
        if (emptyFields.length) {
            emptyFields.forEach((name) => this.credForm.controls[name].markAsDirty());
            this.formElement()?.nativeElement.querySelector<HTMLIonInputElement>(`ion-input[name="${emptyFields[0]}"]`)
                ?.setFocus();

            return;
        }

        if (!CoreNetwork.isOnline()) {
            CoreAlerts.showError(Translate.instant('core.networkerrormsg'));

            return;
        }

        const modal = await CoreLoadings.show();

        // Start the authentication process.
        try {
            const data = await CoreSites.getUserToken(siteUrl, username, password);

            await CoreSites.newSite(data.siteUrl, data.token, data.privateToken);

            // Reset fields so the data is not in the view anymore.
            this.credForm.controls['username'].reset();
            this.credForm.controls['password'].reset();

            await CoreNavigator.navigateToSiteHome({ params: { urlToOpen: this.urlToOpen } });
        } catch (error) {
            if (error instanceof CoreSiteError && CoreLoginHelper.isAppUnsupportedError(error)) {
                await CoreLoginHelper.showAppUnsupportedModal(siteUrl, this.site, error.debug);
            } else {
                CoreLoginHelper.treatUserTokenError(siteUrl, error, username, password);
            }

            if (error.loggedout) {
                CoreNavigator.navigate('/login/sites', { reset: true });
            } else if (error.errorcode === 'forcepasswordchangenotice') {
                // Reset password field.
                this.credForm.controls.password.reset();
            } else if (error.errorcode === 'invalidlogin') {
                this.loginAttempts++;
            }
        } finally {
            modal.dismiss();

            CoreForms.triggerFormSubmittedEvent(this.formElement(), true);
        }
    }

    /**
     * Exceeded attempts message clicked.
     *
     * @param event Click event.
     */
    exceededAttemptsClicked(event: Event): void {
        event.preventDefault();

        if (!(event.target instanceof HTMLAnchorElement)) {
            return;
        }

        this.forgottenPassword();
    }

    /**
     * Forgotten password button clicked.
     */
    forgottenPassword(): void {
        CoreLoginHelper.forgottenPasswordClicked(this.site.getURL(), this.credForm.value.username, this.siteConfig);
    }

    /**
     * Open the sign up page.
     *
     * By default (login_page_customisation.signup_mode "website") the website sign up form opens in the in-app browser.
     * The website form runs all the site's sign up rules (mobile number, allowed countries, State, limits), which
     * Moodle's sign up web service used by the in-app form does not. Set signup_mode to "app" to use the in-app form.
     *
     * The app is prepared to receive a login token, as for a browser login, and the website is told how to return
     * to the app (service, passport, urlscheme). On the IRClass site, signup_path is local_irclass_geo/appsignup.php,
     * which keeps these details with the new account: when the learner opens the confirmation email on their phone,
     * the website offers "Open the app" and the app logs them in. Sites without that page use /login/signup.php,
     * which ignores the extra parameters.
     */
    async openEmailSignup(): Promise<void> {
        const siteUrl = this.site.getURL();

        if (this.loginTexts.signup_mode === 'app') {
            CoreNavigator.navigate('/login/emailsignup', { params: { siteUrl } });

            return;
        }

        const launchParams = CoreUrl.extractUrlParams(await CoreLoginHelper.prepareForSSOLogin(siteUrl));
        const signupUrl = CoreUrl.addParamsToUrl(
            CorePath.concatenatePaths(siteUrl, this.loginTexts.signup_path || '/login/signup.php'),
            { service: launchParams.service, passport: launchParams.passport, urlscheme: launchParams.urlscheme },
        );
        // Open with the website logged out: the in-app browser keeps the website login of the accounts already in the app,
        // and a logged in visitor gets sent back to the app with that account instead of the sign up form (for example
        // when adding an account from "Switch account"). Clearing the session cookies logs out only the in-app browser;
        // the app accounts stay logged in and the browser logs in again by itself when the app opens a site page.
        const browser = CoreOpener.openInApp(signupUrl, { clearsessioncache: 'yes' });
        const siteHome = CoreUrl.removeUrlParts(siteUrl, CoreUrlPartNames.Protocol).replace(/\/$/, '');

        let pagesLoaded = 0;
        let returnedToApp = false;
        const loadStart = browser.on('loadstart').subscribe((event) => {
            if (event.url.includes(`${CoreConstants.CONFIG.customurlscheme}://`)) {
                // The website sent a login token back (the learner was already logged in there). The app handles it.
                returnedToApp = true;

                return;
            }

            // "Continue" on the "check your email" page goes to the site home page: the sign up is done, close the browser.
            const target = CoreUrl.removeUrlParts(
                event.url,
                [CoreUrlPartNames.Protocol, CoreUrlPartNames.Query, CoreUrlPartNames.Fragment],
            ).replace(/\/(index\.php)?$/, '');
            if (pagesLoaded > 1 && target === siteHome) {
                CoreOpener.closeInAppBrowser();
            }
        });
        const loadStop = browser.on('loadstop').subscribe(() => {
            pagesLoaded++;
        });
        const exit = browser.on('exit').subscribe(async () => {
            loadStart.unsubscribe();
            loadStop.unsubscribe();
            exit.unsubscribe();

            // After going past the first page (the form was sent), remind the learner to confirm their email.
            // Closed automatically when the app gets logged in from the confirmation link (see constructor).
            if (pagesLoaded > 1 && !returnedToApp && !this.viewLeft) {
                this.dismissSignupReminder();
                const reminder = await CoreAlerts.show({
                    message: this.loginTexts.signup_return_message ||
                        'If you created an account, open the confirmation email we sent you, then log in here.',
                });
                this.signupReminder = reminder;
                await reminder.onDidDismiss();
                if (this.signupReminder === reminder) {
                    this.signupReminder = undefined;
                }
            }
        });
    }

    /**
     * Open settings page.
     */
    openSettings(): void {
        CoreNavigator.navigate('/settings');
    }

    /**
     * @inheritdoc
     */
    ngOnDestroy(): void {
        this.viewLeft = true;
        this.dismissSignupReminder();
        CoreEvents.trigger(
            CoreEvents.LOGIN_SITE_UNCHECKED,
            {
                config: this.siteConfig,
                loginSuccessful: !!this.siteId,
            },
            this.siteId,
        );
        this.valueChangeSubscription?.unsubscribe();
        this.alwaysShowLoginFormObserver?.off();
        this.loginObserver?.off();
    }

}

/**
 * Login page settings that can be customised in client.config.json (login_page_customisation).
 * username_required, password_required: message under an empty field when tapping Log in (default "Username required",
 * "Password required").
 * signup_mode: "website" (default, website sign up form in the in-app browser) or "app" (Moodle's in-app form).
 * signup_path: website page opened for "website" sign up (default /login/signup.php).
 */
type CoreLoginPageTextKey = 'welcome_title' | 'welcome_subtitle' | 'username_label' | 'username_placeholder' |
    'password_label' | 'password_placeholder' | 'username_required' | 'password_required' | 'forgot_password_label' |
    'signup_prompt' | 'signup_label' |
    'site_url_to_show' | 'signup_mode' | 'signup_return_message' | 'signup_path';
