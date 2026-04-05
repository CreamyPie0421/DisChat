# DisChat Mobile

A Discord-style React Native mobile starter app built with Expo and Firebase Authentication.

## Features

- Email/password login and registration with Firebase Auth
- Discord-inspired UI shell:
  - server rail
  - channel list
  - chat message timeline
  - message composer
- Sign out from profile avatar

## 1) Firebase setup

1. Create a Firebase project at https://console.firebase.google.com
2. Enable Authentication -> Sign-in method -> Email/Password
3. Create a Web app in your Firebase project and copy config values
4. Create a local environment file:

```bash
cp .env.example .env
```

5. Fill all EXPO_PUBLIC_FIREBASE_* values in .env, including:

```txt
EXPO_PUBLIC_FIREBASE_DATABASE_URL=https://your-project-default-rtdb.region.firebasedatabase.app
```

Use the exact database URL shown in your Firebase warning/console (region-specific URL).

6. (Optional) To allow Google login in app, also set:

```txt
EXPO_PUBLIC_GOOGLE_EXPO_CLIENT_ID=your-expo-client-id.apps.googleusercontent.com
EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID=your-android-client-id.apps.googleusercontent.com
EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=your-ios-client-id.apps.googleusercontent.com
EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=your-web-client-id.apps.googleusercontent.com
```

Get these from Google Cloud OAuth credentials and enable Google provider in Firebase Auth.

## 2) Run the app

```bash
npm install
npm run start
```

Then run on device/emulator:

- Android: press `a` in Expo terminal or run `npm run android`
- iOS (macOS): press `i` or run `npm run ios`
- Web preview: run `npm run web`

## 3) Enable realtime messaging (Realtime Database)

1. In Firebase Console, open Realtime Database.
2. Click Create Database and start in test mode (for development).
3. For production, use authenticated rules like this:

```json
{
  "rules": {
    "users": {
      ".read": "auth != null",
      "$uid": {
        ".write": "auth != null && auth.uid === $uid"
      }
    },
    "chats": {
      ".read": "auth != null",
      ".indexOn": ["updatedAt"],
      "$chatId": {
        ".write": "auth != null && (!data.exists() ? newData.child('participants/' + auth.uid).val() === true : (data.child('participants/' + auth.uid).val() === true && (data.child('isGroup').val() != true || data.child('admins/' + auth.uid).val() === true || (newData.child('participants').val() == data.child('participants').val() && newData.child('admins').val() == data.child('admins').val() && newData.child('createdBy').val() == data.child('createdBy').val()))))"
      }
    },
    "messages": {
      "$chatId": {
        ".indexOn": ["updatedAt"],
        ".read": "auth != null && root.child('chats/' + $chatId + '/participants/' + auth.uid).val() === true",
        "$messageId": {
          ".write": "auth != null && root.child('chats/' + $chatId + '/participants/' + auth.uid).val() === true"
        }
      }
    },
    "typing": {
      ".read": "auth != null",
      "$chatId": {
        "$uid": {
          ".write": "auth != null && auth.uid === $uid"
        }
      }
    }
  }
}
```

## Notes

- The app now listens to Realtime Database in realtime and updates chat rows automatically.
- Online presence is stored in `users/{uid}`.
- Direct chats are stored in `chats/{chatId}` where `chatId` is a deterministic user-pair ID.
- Conversation messages are stored under `messages/{chatId}`.
- Typing presence is stored under `typing/{chatId}/{uid}`.
- On logout, the app now marks `users/{uid}.online` as `false` immediately before sign-out to avoid stale online status.
