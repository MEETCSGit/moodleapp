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

#import <Cordova/CDVPlugin.h>
#import <UIKit/UIKit.h>

/**
 * Saves a copy of a downloaded file (certificate, invoice) where the learner chooses in the Files app, for example the
 * Downloads folder: iOS has no shared Downloads folder that an app can write to directly, so this shows the system
 * "Save to Files" screen with the file name.
 */
@interface Downloads : CDVPlugin <UIDocumentPickerDelegate>

@property (nonatomic, copy) NSString *callbackId;
@property (nonatomic, strong) NSURL *tempFile;

- (void)saveToDownloads:(CDVInvokedUrlCommand *)command;
- (void)share:(CDVInvokedUrlCommand *)command;

@end

@implementation Downloads

- (void)saveToDownloads:(CDVInvokedUrlCommand *)command
{
    NSString *source = [command argumentAtIndex:0 withDefault:@""];
    NSString *name = [command argumentAtIndex:1 withDefault:@"file.pdf"];
    NSURL *sourceUrl = [source hasPrefix:@"file:"] ? [NSURL URLWithString:source] : [NSURL fileURLWithPath:source];

    if (sourceUrl == nil || ![[NSFileManager defaultManager] fileExistsAtPath:sourceUrl.path]) {
        [self.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                                                 messageAsString:@"file_not_found"]
                                    callbackId:command.callbackId];
        return;
    }

    // Copy with the real file name, so the Save to Files screen shows it (the app stores files under generated names).
    NSString *safeName = [[name componentsSeparatedByString:@"/"] componentsJoinedByString:@"-"];
    NSURL *temp = [NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:safeName]];
    NSFileManager *manager = [NSFileManager defaultManager];
    [manager removeItemAtURL:temp error:nil];
    NSError *error = nil;
    if (![manager copyItemAtURL:sourceUrl toURL:temp error:&error]) {
        [self.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                                                 messageAsString:@"save_failed"]
                                    callbackId:command.callbackId];
        return;
    }

    self.callbackId = command.callbackId;
    self.tempFile = temp;

    dispatch_async(dispatch_get_main_queue(), ^{
        UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForExportingURLs:@[temp]
                                                                                                       asCopy:YES];
        picker.delegate = self;
        picker.modalPresentationStyle = UIModalPresentationFormSheet;
        [self.viewController presentViewController:picker animated:YES completion:nil];
    });
}

/**
 * Shows the system share sheet for a downloaded file, with its real name: it offers "Save to Files" for every file, and
 * "Save Image" or "Save Video" for photos and videos. Used for files the site lets the learner download.
 */
- (void)share:(CDVInvokedUrlCommand *)command
{
    NSString *source = [command argumentAtIndex:0 withDefault:@""];
    NSString *name = [command argumentAtIndex:1 withDefault:@"file"];
    NSURL *sourceUrl = [source hasPrefix:@"file:"] ? [NSURL URLWithString:source] : [NSURL fileURLWithPath:source];

    if (sourceUrl == nil || ![[NSFileManager defaultManager] fileExistsAtPath:sourceUrl.path]) {
        [self.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                                                 messageAsString:@"file_not_found"]
                                    callbackId:command.callbackId];
        return;
    }

    // Copy with the real file name, which the share sheet and the saved file use (the app stores files under generated
    // names). Each share gets its own folder, so two shares never use the same copy.
    NSString *safeName = [[name componentsSeparatedByString:@"/"] componentsJoinedByString:@"-"];
    NSString *folder = [NSTemporaryDirectory() stringByAppendingPathComponent:[[NSUUID UUID] UUIDString]];
    NSFileManager *manager = [NSFileManager defaultManager];
    NSError *error = nil;
    [manager createDirectoryAtPath:folder withIntermediateDirectories:YES attributes:nil error:nil];
    NSURL *temp = [NSURL fileURLWithPath:[folder stringByAppendingPathComponent:safeName]];
    if (![manager copyItemAtURL:sourceUrl toURL:temp error:&error]) {
        [manager removeItemAtPath:folder error:nil];
        [self.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_ERROR
                                                                 messageAsString:@"save_failed"]
                                    callbackId:command.callbackId];
        return;
    }

    NSString *callbackId = command.callbackId;
    dispatch_async(dispatch_get_main_queue(), ^{
        UIActivityViewController *sheet = [[UIActivityViewController alloc] initWithActivityItems:@[temp]
                                                                            applicationActivities:nil];
        __weak Downloads *weakSelf = self;
        sheet.completionWithItemsHandler = ^(UIActivityType activityType, BOOL completed, NSArray *items, NSError *shareError) {
            [[NSFileManager defaultManager] removeItemAtPath:folder error:nil];
            [weakSelf.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_OK
                                                                     messageAsDictionary:@{
                                                                         @"saved": @(completed),
                                                                         @"name": completed ? safeName : @"",
                                                                         @"location": activityType ?: @"",
                                                                     }]
                                            callbackId:callbackId];
        };

        // On iPad the sheet is a popover and needs a place to point at: the middle of the screen.
        UIView *view = self.viewController.view;
        sheet.popoverPresentationController.sourceView = view;
        sheet.popoverPresentationController.sourceRect = CGRectMake(CGRectGetMidX(view.bounds), CGRectGetMidY(view.bounds), 0, 0);
        sheet.popoverPresentationController.permittedArrowDirections = 0;

        // Present from the top screen shown, which may itself be presented over the app.
        UIViewController *presenter = self.viewController;
        while (presenter.presentedViewController != nil && !presenter.presentedViewController.isBeingDismissed) {
            presenter = presenter.presentedViewController;
        }
        [presenter presentViewController:sheet animated:YES completion:nil];
    });
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls
{
    NSURL *saved = urls.firstObject;
    [self finishWithResult:@{
        @"saved": @YES,
        @"name": saved.lastPathComponent ?: (self.tempFile.lastPathComponent ?: @""),
        @"location": saved.URLByDeletingLastPathComponent.lastPathComponent ?: @"",
    }];
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller
{
    [self finishWithResult:@{ @"saved": @NO, @"name": @"", @"location": @"" }];
}

- (void)finishWithResult:(NSDictionary *)result
{
    if (self.tempFile) {
        [[NSFileManager defaultManager] removeItemAtURL:self.tempFile error:nil];
        self.tempFile = nil;
    }
    if (self.callbackId) {
        [self.commandDelegate sendPluginResult:[CDVPluginResult resultWithStatus:CDVCommandStatus_OK
                                                             messageAsDictionary:result]
                                    callbackId:self.callbackId];
        self.callbackId = nil;
    }
}

@end
