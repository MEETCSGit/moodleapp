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

import { AfterViewInit, Component, ElementRef, Input, OnDestroy, inject } from '@angular/core';
import { CoreSharedModule } from '@/core/shared.module';
import { ModalController } from '@singletons';
import {
    CoreIrclassConvertError,
    CoreIrclassPdfNoLoginError,
    CoreIrclassViewOnlyFetchOptions,
    coreIrclassFetchConvertedPdf,
    coreIrclassFetchViewOnlyFile,
    coreIrclassFetchViewOnlyPdf,
} from './pdf-fetch';

/**
 * Largest drawing of one page, in pixels. Only the part of a page near the screen is drawn, so this is rarely reached; beyond
 * it the part is drawn at a lower resolution and stretched, so memory stays low (the system closes the app otherwise).
 */
const MAX_CANVAS_PIXELS = 6_000_000;

/** Scale of a sheet at its real size: pdf.js draws 1 PDF point as 1 CSS pixel at scale 1; real size is 96/72 of that. */
const SHEET_SCALE = 96 / 72;

/** Largest text file shown, in bytes (the website shows the first megabyte too). */
const MAX_TEXT_BYTES = 1048576;

/**
 * IRClass: the app's own viewer for view-only PDFs (site plugin local_irclass_resrestrict).
 *
 * Uses the pdf.js legacy build shipped with the app (src/assets/irclass/pdfjs), so it works on older Android WebViews and
 * does not depend on the website's viewer. The PDF is kept in memory only: no download, print, share or "open with".
 * If the PDF cannot be fetched, the website viewer is offered instead.
 *
 * Only the part of each page near the screen is drawn, at the screen density, so it stays sharp at any zoom and uses little
 * memory (whole pages drawn zoomed made the system close the app).
 *
 * A view-only Word, Excel or PowerPoint document is shown the same way, from the PDF the site makes of it (viewer
 * "converted"); the original document is never fetched.
 *
 * A view-only image or text file (viewer "native") is shown here too, fetched the same way, instead of in a browser.
 */
@Component({
    selector: 'core-irclass-pdf-viewer',
    templateUrl: 'pdf-viewer.html',
    styleUrl: 'pdf-viewer.scss',
    imports: [CoreSharedModule],
})
export class CoreIrclassPdfViewerComponent implements AfterViewInit, OnDestroy {

    @Input({ required: true }) title!: string;
    @Input() pdfUrl?: string; // Website file address of a PDF.
    @Input() convertedPath?: string; // Site path of an Office document shown from the PDF the site makes of it.
    @Input() fileUrl?: string; // Website file address of an image or a text file.
    @Input() fileKind?: 'image' | 'text'; // Kind of the file in fileUrl.
    @Input() spreadsheet = false; // A spreadsheet (one page per sheet): shown at its real size from the top left.
    @Input() openFallback?: () => Promise<void>; // Opens the website viewer.

    loading = true;
    failed = false;
    noLogin = false; // No login key available yet: try again in a few minutes.
    preparing = false; // The site is making the PDF of an Office document.
    waitingMinutes = 0; // Waiting for the site to allow a new login, at most this many minutes.
    failedMessage = 'core.irclasspdfunavailable'; // Lang key of the message when it cannot be shown.
    errorDetail = ''; // Technical reason, shown small to help support.
    zoom = 1;
    imageUrl?: string; // Image in memory (blob address).
    text?: string; // Text file contents.
    pageSizes: PageSize[] = []; // Size on screen of each page (each sheet of a spreadsheet).

    protected document?: PdfjsDocument;
    protected loadingTask?: PdfjsLoadingTask;
    protected destroyed = false;
    protected drawn = new Map<number, Region>(); // Page number → part of the page drawn.
    protected drawingTasks = new Map<number, PdfjsRenderTask>(); // Drawings in progress.
    protected drawingFor = new Map<number, Region>(); // Page number → part being drawn (or about to be).
    protected drawTimer?: number;
    protected element: ElementRef<HTMLElement> = inject(ElementRef);

    /**
     * @inheritdoc
     */
    async ngAfterViewInit(): Promise<void> {
        try {
            if (this.fileKind && this.fileUrl) {
                await this.loadFile(this.fileUrl, this.fileKind);

                return;
            }

            const [lib, data] = await Promise.all([loadPdfjs(), this.fetchPdf()]);
            const base = pdfjsBaseUrl();
            this.loadingTask = lib.getDocument({
                data,
                cMapUrl: `${base}cmaps/`,
                cMapPacked: true,
                standardFontDataUrl: `${base}standard_fonts/`,
                wasmUrl: `${base}wasm/`,
                iccUrl: `${base}iccs/`,
                enableXfa: false,
            });
            this.document = await this.loadingTask.promise;

            if (this.destroyed) {
                this.loadingTask.destroy();

                return;
            }

            this.loading = false;
            // After the viewer is shown: size the pages and draw the part on screen.
            setTimeout(() => this.layoutPages());
        } catch (error) {
            this.loading = false;
            this.failed = true;
            this.noLogin = error instanceof CoreIrclassPdfNoLoginError;
            this.failedMessage = this.getFailedMessage(error);
            this.errorDetail = describeError(error);
        }
    }

    /**
     * Get the PDF to show: the PDF file, or the PDF the site makes of an Office document.
     *
     * @returns PDF data.
     */
    protected async fetchPdf(): Promise<Uint8Array> {
        const options = this.getFetchOptions();

        const data = this.convertedPath
            ? await coreIrclassFetchConvertedPdf(this.convertedPath, options)
            : await coreIrclassFetchViewOnlyPdf(this.pdfUrl ?? '', options);
        this.waitingMinutes = 0;

        return data;
    }

    /**
     * Get and show an image or a text file, kept in memory only.
     *
     * @param url Website file address.
     * @param kind Kind of file.
     */
    protected async loadFile(url: string, kind: 'image' | 'text'): Promise<void> {
        const { data, mimetype } = await coreIrclassFetchViewOnlyFile(url, this.getFetchOptions());
        this.waitingMinutes = 0;
        if (this.destroyed) {
            return;
        }

        if (kind === 'image') {
            const type = mimetype.startsWith('image/') ? mimetype : undefined;
            this.imageUrl = URL.createObjectURL(new Blob([data], type ? { type } : {}));
        } else {
            this.text = new TextDecoder('utf-8').decode(data.subarray(0, MAX_TEXT_BYTES));
        }
        this.loading = false;
    }

    /**
     * Options to get the file: show the waits, and stop when the viewer is closed.
     *
     * @returns Options.
     */
    protected getFetchOptions(): CoreIrclassViewOnlyFetchOptions {
        return {
            onWaiting: (seconds) => {
                this.waitingMinutes = Math.max(1, Math.ceil(seconds / 60));
            },
            onPreparing: () => {
                this.waitingMinutes = 0;
                this.preparing = true;
            },
            isCancelled: () => this.destroyed,
        };
    }

    /**
     * Get the message to show when the file cannot be shown.
     *
     * @param error Error.
     * @returns Lang key.
     */
    protected getFailedMessage(error: unknown): string {
        if (error instanceof CoreIrclassPdfNoLoginError) {
            return 'core.irclasspdfnologin';
        }
        if (error instanceof CoreIrclassConvertError) {
            return error.state === 'toolarge' ? 'core.irclassdoctoolarge'
                : (error.state === 'unavailable' ? 'core.irclassdocunavailable' : 'core.irclassdocfailed');
        }

        if (this.fileKind) {
            return 'core.irclassfileunavailable';
        }

        return this.convertedPath ? 'core.irclassdocnotloaded' : 'core.irclasspdfunavailable';
    }

    /**
     * Change the zoom and draw the pages again, keeping the same part of the document in the middle of the screen.
     *
     * @param step +1 to zoom in, -1 to zoom out.
     */
    changeZoom(step: number): void {
        const levels = this.zoomLevels;
        const index = Math.max(0, Math.min(levels.length - 1, levels.indexOf(this.zoom) + step));
        if (levels[index] === this.zoom) {
            return;
        }
        this.zoom = levels[index];
        if (this.imageUrl || this.text !== undefined) {
            return; // The image or text is sized by the zoom in the template.
        }
        this.layoutPages(true);
    }

    /**
     * Zoom levels. A spreadsheet starts at its real size (1) and can be zoomed out to see more of the sheet; other files start
     * fitting the screen width (1) and can only be zoomed in.
     *
     * @returns Levels, smallest first.
     */
    get zoomLevels(): number[] {
        return this.spreadsheet ? [0.25, 0.5, 0.75, 1, 1.5, 2] : [1, 1.5, 2, 3];
    }

    /**
     * Work out the size of every page at the current zoom, then draw the part on screen. A spreadsheet sheet is shown at its
     * real size; other pages fit the screen width.
     *
     * @param keepCentre Keep the part of the document in the middle of the screen there (after a zoom).
     */
    protected async layoutPages(keepCentre = false): Promise<void> {
        if (!this.document) {
            return;
        }
        const zoom = this.zoom;
        const scrollElement = await this.getScrollElement();
        const screenWidth = scrollElement?.clientWidth || window.innerWidth;
        const sizes: PageSize[] = [];
        for (let pageNumber = 1; pageNumber <= this.document.numPages; pageNumber++) {
            const page = await this.document.getPage(pageNumber);
            const baseScale = this.spreadsheet ? SHEET_SCALE : (screenWidth - 16) / page.getViewport({ scale: 1 }).width;
            const scale = baseScale * zoom;
            const viewport = page.getViewport({ scale });
            sizes.push({ width: Math.floor(viewport.width), height: Math.floor(viewport.height), scale });
        }
        if (zoom !== this.zoom || this.destroyed) {
            return; // The zoom changed meanwhile: that call lays them out.
        }

        // Where the middle of the screen is, as a fraction of the document, to keep it there.
        const centre = keepCentre && scrollElement && scrollElement.scrollWidth && scrollElement.scrollHeight
            ? {
                x: (scrollElement.scrollLeft + scrollElement.clientWidth / 2) / scrollElement.scrollWidth,
                y: (scrollElement.scrollTop + scrollElement.clientHeight / 2) / scrollElement.scrollHeight,
            }
            : undefined;

        this.cancelDrawings();
        // The drawings were made for the old size: hide and free them until they are drawn again.
        this.element.nativeElement.querySelectorAll<HTMLCanvasElement>('.core-irclass-sheet canvas').forEach((canvas) => {
            canvas.width = 1;
            canvas.height = 1;
            canvas.style.width = '0';
        });
        this.pageSizes = sizes;

        // Draw after the pages have their new size on screen.
        setTimeout(() => {
            if (this.destroyed) {
                return;
            }
            if (centre && scrollElement) {
                scrollElement.scrollLeft = Math.max(0, centre.x * scrollElement.scrollWidth - scrollElement.clientWidth / 2);
                scrollElement.scrollTop = Math.max(0, centre.y * scrollElement.scrollHeight - scrollElement.clientHeight / 2);
            }
            this.renderVisibleRegions();
        });
    }

    /**
     * The viewer was scrolled: draw the part of the pages now on screen, once the scrolling pauses.
     */
    onScroll(): void {
        clearTimeout(this.drawTimer);
        this.drawTimer = window.setTimeout(() => this.renderVisibleRegions(), 100);
    }

    /**
     * Get the scrolling element of the viewer.
     *
     * @returns Element.
     */
    protected async getScrollElement(): Promise<HTMLElement | undefined> {
        const content = this.element.nativeElement.querySelector<HTMLIonContentElement>('ion-content');

        return await content?.getScrollElement();
    }

    /**
     * Draw only the part of each page that is on screen (plus a margin), and free the pages far from the screen.
     */
    protected async renderVisibleRegions(): Promise<void> {
        const scrollElement = await this.getScrollElement();
        if (!scrollElement || !this.document || this.destroyed) {
            return;
        }
        const view = scrollElement.getBoundingClientRect();
        const marginX = 200;
        const marginY = Math.round(view.height * 0.75); // Most scrolling is up and down.

        this.element.nativeElement.querySelectorAll<HTMLElement>('.core-irclass-sheet').forEach((sheet) => {
            const canvas = sheet.querySelector('canvas');
            const pageNumber = Number(sheet.dataset.page);
            if (!canvas) {
                return;
            }
            const rect = sheet.getBoundingClientRect();
            const visible = intersect(rect, view.left, view.top, view.right, view.bottom);
            const wanted = intersect(
                rect,
                view.left - marginX,
                view.top - marginY,
                view.right + marginX,
                view.bottom + marginY,
            );

            if (!wanted) {
                // Far from the screen: stop and free its drawing.
                this.drawingTasks.get(pageNumber)?.cancel();
                this.drawingTasks.delete(pageNumber);
                this.drawingFor.delete(pageNumber);
                if (this.drawn.has(pageNumber)) {
                    canvas.width = 1;
                    canvas.height = 1;
                    canvas.style.width = '0';
                    this.drawn.delete(pageNumber);
                }

                return;
            }

            const drawn = this.drawn.get(pageNumber);
            if (drawn && (!visible || contains(drawn, visible))) {
                return; // What is on screen is drawn already.
            }
            const drawing = this.drawingFor.get(pageNumber);
            if (drawing && (!visible || contains(drawing, visible))) {
                return; // Being drawn already.
            }

            this.renderRegion(pageNumber, canvas, wanted);
        });
    }

    /**
     * Draw a part of a page. It is drawn aside and then shown, so the previous drawing stays until the new one is ready.
     *
     * @param pageNumber Page number.
     * @param canvas Canvas of the page.
     * @param region Part to draw, in screen pixels from the top left of the page.
     */
    protected async renderRegion(pageNumber: number, canvas: HTMLCanvasElement, region: Region): Promise<void> {
        const size = this.pageSizes[pageNumber - 1];
        if (!this.document || !size) {
            return;
        }
        this.drawingTasks.get(pageNumber)?.cancel();
        this.drawingTasks.delete(pageNumber);
        this.drawingFor.set(pageNumber, region);

        const page = await this.document.getPage(pageNumber);
        if (this.destroyed || this.drawingFor.get(pageNumber) !== region) {
            return; // Closed, or a newer drawing was asked meanwhile.
        }
        const viewport = page.getViewport({ scale: size.scale });
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_CANVAS_PIXELS / (region.width * region.height)));
        const drawing = document.createElement('canvas');
        drawing.width = Math.max(1, Math.ceil(region.width * ratio));
        drawing.height = Math.max(1, Math.ceil(region.height * ratio));
        const context = drawing.getContext('2d');
        if (!context) {
            this.drawingFor.delete(pageNumber);

            return;
        }

        const task = page.render({
            canvas: drawing,
            canvasContext: context,
            viewport,
            // Moves the page so the region is at the top left of the drawing, at the screen density.
            transform: [ratio, 0, 0, ratio, -region.x * ratio, -region.y * ratio],
        });
        this.drawingTasks.set(pageNumber, task);
        let done = false;
        try {
            await task.promise;
            done = true;
        } catch {
            // Cancelled by a newer drawing, a zoom or closing.
        } finally {
            if (this.drawingTasks.get(pageNumber) === task) {
                this.drawingTasks.delete(pageNumber);
                this.drawingFor.delete(pageNumber);
            }
        }

        if (done && !this.destroyed && size === this.pageSizes[pageNumber - 1]) {
            canvas.width = drawing.width;
            canvas.height = drawing.height;
            canvas.style.left = `${region.x}px`;
            canvas.style.top = `${region.y}px`;
            canvas.style.width = `${region.width}px`;
            canvas.style.height = `${region.height}px`;
            canvas.getContext('2d')?.drawImage(drawing, 0, 0);
            this.drawn.set(pageNumber, region);
        }
        // Free the drawing aside now (Android frees the memory of a canvas late otherwise).
        drawing.width = 1;
        drawing.height = 1;
    }

    /**
     * Stop all drawings in progress and forget what is drawn.
     */
    protected cancelDrawings(): void {
        this.drawingTasks.forEach((task) => task.cancel());
        this.drawingTasks.clear();
        this.drawingFor.clear();
        this.drawn.clear();
    }

    /**
     * Open the website viewer instead (the PDF could not be fetched).
     */
    async openWebsiteViewer(): Promise<void> {
        this.close();
        await this.openFallback?.();
    }

    /**
     * Close the viewer.
     */
    close(): void {
        ModalController.dismiss();
    }

    /**
     * @inheritdoc
     */
    ngOnDestroy(): void {
        this.destroyed = true;
        clearTimeout(this.drawTimer);
        this.cancelDrawings();
        if (this.imageUrl) {
            URL.revokeObjectURL(this.imageUrl); // Frees the image from memory.
        }
        // Frees the PDF from memory and stops pdf.js.
        this.loadingTask?.destroy();
    }

}

/**
 * Part of a rectangle on screen inside some limits.
 *
 * @param rect Rectangle on screen.
 * @param left Left limit.
 * @param top Top limit.
 * @param right Right limit.
 * @param bottom Bottom limit.
 * @returns Part inside, from the top left of the rectangle, or undefined when none.
 */
function intersect(rect: DOMRect, left: number, top: number, right: number, bottom: number): Region | undefined {
    const x1 = Math.max(rect.left, left);
    const y1 = Math.max(rect.top, top);
    const x2 = Math.min(rect.right, right);
    const y2 = Math.min(rect.bottom, bottom);
    if (x2 - x1 < 1 || y2 - y1 < 1) {
        return;
    }

    return { x: x1 - rect.left, y: y1 - rect.top, width: x2 - x1, height: y2 - y1 };
}

/**
 * Whether a region holds another one (with a pixel of tolerance).
 *
 * @param outer Outer region.
 * @param inner Inner region.
 * @returns Whether it holds it.
 */
function contains(outer: Region, inner: Region): boolean {
    return inner.x >= outer.x - 1 && inner.y >= outer.y - 1 && inner.x + inner.width <= outer.x + outer.width + 1 &&
        inner.y + inner.height <= outer.y + outer.height + 1;
}

/**
 * Short technical description of an error (plugin errors are objects with status and error).
 *
 * @param error Error.
 * @returns Description.
 */
function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    const object = error as { status?: number; error?: string } | undefined;

    return [object?.status !== undefined ? 'HTTP ' + object.status : '', object?.error ?? ''].filter(Boolean).join(' ') ||
        String(error);
}

/**
 * Address of the pdf.js files shipped with the app.
 *
 * @returns Address ending in a slash.
 */
function pdfjsBaseUrl(): string {
    return new URL('assets/irclass/pdfjs/', document.baseURI).href;
}

let pdfjsPromise: Promise<PdfjsLib> | undefined;

/**
 * Load pdf.js (an ES module, loaded outside the app bundle with a module script).
 *
 * @returns pdf.js.
 */
function loadPdfjs(): Promise<PdfjsLib> {
    if (pdfjsPromise) {
        return pdfjsPromise;
    }

    pdfjsPromise = new Promise<PdfjsLib>((resolve, reject) => {
        const win = window as unknown as { irclassPdfjs?: PdfjsLib };
        const base = pdfjsBaseUrl();
        const timeout = setTimeout(() => reject(new Error('pdf.js could not be loaded')), 30000);

        window.addEventListener('irclasspdfjsready', () => {
            clearTimeout(timeout);
            if (!win.irclassPdfjs) {
                reject(new Error('pdf.js could not be loaded'));

                return;
            }
            win.irclassPdfjs.GlobalWorkerOptions.workerSrc = `${base}pdf.worker.min.js`;
            resolve(win.irclassPdfjs);
        }, { once: true });

        const script = document.createElement('script');
        script.type = 'module';
        script.textContent = `import * as lib from '${base}pdf.min.js';
window.irclassPdfjs = lib;
window.dispatchEvent(new Event('irclasspdfjsready'));`;
        document.head.appendChild(script);
    }).catch((error) => {
        pdfjsPromise = undefined; // Try again next time.

        throw error;
    });

    return pdfjsPromise;
}

/**
 * Size of a page on screen and the pdf.js scale it is drawn at.
 */
type PageSize = { width: number; height: number; scale: number };

/**
 * Part of a page, in screen pixels from its top left.
 */
type Region = { x: number; y: number; width: number; height: number };

/**
 * The parts of pdf.js used by the viewer.
 */
type PdfjsLib = {
    GlobalWorkerOptions: { workerSrc: string }; // eslint-disable-line @typescript-eslint/naming-convention
    getDocument(params: Record<string, unknown>): PdfjsLoadingTask;
};

type PdfjsLoadingTask = {
    promise: Promise<PdfjsDocument>;
    destroy(): Promise<void>;
};

type PdfjsDocument = {
    numPages: number;
    getPage(pageNumber: number): Promise<PdfjsPage>;
};

type PdfjsPage = {
    getViewport(params: { scale: number }): { width: number; height: number };
    render(params: {
        canvas: HTMLCanvasElement;
        canvasContext: CanvasRenderingContext2D;
        viewport: unknown;
        transform?: number[]; // Applied before the viewport transform.
    }): PdfjsRenderTask;
};
type PdfjsRenderTask = {
    promise: Promise<void>;
    cancel(): void;
};
