import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import {
  limitToLast,
  onDisconnect,
  onValue,
  orderByChild,
  push,
  query as dbQuery,
  ref,
  remove,
  set,
  update,
} from 'firebase/database';
import { auth, db, hasFirebaseConfig } from './src/firebase';

type AuthMode = 'login' | 'register';

type OnlineUser = {
  id: string;
  name: string;
  online: boolean;
  lastSeen?: number;
};

type Conversation = {
  id: string;
  peerId: string;
  participantIds: string[];
  isGroup?: boolean;
  admins?: Record<string, boolean>;
  createdBy?: string;
  name: string;
  message: string;
  time: string;
  updatedAt: number;
  unread: number;
  online?: boolean;
};

type ChatMessage = {
  id: string;
  text: string;
  senderId: string;
  senderName: string;
  time: string;
  isEdited: boolean;
  sortValue: number;
  seenBy: Record<string, boolean>;
  reactions?: Record<string, Record<string, boolean>>;
  replyTo?: {
    id: string;
    text: string;
    senderName: string;
  };
};

type ThemeMode = 'dark' | 'light';
type HomeFeature = 'chats' | 'online' | 'settings';

const APP_THEMES: Record<
  ThemeMode,
  {
    pageBg: string;
    cardBg: string;
    sectionBg: string;
    textPrimary: string;
    textSecondary: string;
    accent: string;
    border: string;
    inputBg: string;
    inputBorder: string;
    success: string;
    danger: string;
    sidebarBg: string;
    threadBubbleMine: string;
    threadBubbleOther: string;
    avatarBg: string;
    avatarBgMuted: string;
    avatarText: string;
  }
> = {
  dark: {
    pageBg: '#0b1621',
    cardBg: '#15273a',
    sectionBg: '#18293c',
    textPrimary: '#f5f7fc',
    textSecondary: '#9aa7bf',
    accent: '#1982ff',
    border: '#26435d',
    inputBg: '#162536',
    inputBorder: '#26435d',
    success: '#3ad57d',
    danger: '#ff8e94',
    sidebarBg: '#0f1e2d',
    threadBubbleMine: '#1f5fa8',
    threadBubbleOther: '#15273a',
    avatarBg: '#2c5274',
    avatarBgMuted: '#38506b',
    avatarText: '#ffffff',
  },
  light: {
    pageBg: '#f3f6fb',
    cardBg: '#ffffff',
    sectionBg: '#e8eef7',
    textPrimary: '#112338',
    textSecondary: '#5b6f88',
    accent: '#186de0',
    border: '#c9d7ea',
    inputBg: '#ffffff',
    inputBorder: '#c9d7ea',
    success: '#1ca65a',
    danger: '#d6404f',
    sidebarBg: '#e7eef8',
    threadBubbleMine: '#d6e7ff',
    threadBubbleOther: '#ffffff',
    avatarBg: '#c9dbf4',
    avatarBgMuted: '#dde7f6',
    avatarText: '#1f3550',
  },
};

const formatConversationTime = (value: Date | null): string => {
  if (!value) {
    return 'Now';
  }

  const now = new Date();
  const sameDay = now.toDateString() === value.toDateString();
  if (sameDay) {
    return value.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  return value.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const formatLastSeen = (timestamp?: number): string => {
  if (!timestamp) {
    return 'Offline';
  }

  const deltaMs = Date.now() - timestamp;
  const deltaMinutes = Math.max(1, Math.floor(deltaMs / 60000));

  if (deltaMinutes < 60) {
    return `Last seen ${deltaMinutes}m ago`;
  }

  const deltaHours = Math.floor(deltaMinutes / 60);
  if (deltaHours < 24) {
    return `Last seen ${deltaHours}h ago`;
  }

  const deltaDays = Math.floor(deltaHours / 24);
  return `Last seen ${deltaDays}d ago`;
};

const buildDirectChatId = (a: string, b: string): string => {
  const [first, second] = [a, b].sort();
  return `${first}__${second}`;
};

const buildAvatarInitials = (label: string, isGroup?: boolean): string => {
  const clean = label.trim();
  if (!clean) {
    return '?';
  }

  if (!isGroup) {
    return clean[0].toUpperCase();
  }

  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }

  return `${parts[0][0] ?? ''}${parts[1][0] ?? ''}`.toUpperCase();
};

export default function App() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pendingAuth, setPendingAuth] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  const [onlineUsers, setOnlineUsers] = useState<OnlineUser[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [latestMessageByChat, setLatestMessageByChat] = useState<
    Record<string, { text: string; updatedAt: number; seenByMe: boolean }>
  >({});
  const [unreadCountByChat, setUnreadCountByChat] = useState<Record<string, number>>({});
  const [readCursorByChat, setReadCursorByChat] = useState<Record<string, number>>({});

  const [composerText, setComposerText] = useState('');
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [replyTarget, setReplyTarget] = useState<ChatMessage | null>(null);
  const [contextMenuMessage, setContextMenuMessage] = useState<ChatMessage | null>(null);
  const [typingByChat, setTypingByChat] = useState<Record<string, string[]>>({});
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [homeFeature, setHomeFeature] = useState<HomeFeature>('chats');
  const [themeMode, setThemeMode] = useState<ThemeMode>('dark');
  const [isCreateGroupOpen, setIsCreateGroupOpen] = useState(false);
  const [groupNameInput, setGroupNameInput] = useState('');
  const [selectedGroupMembers, setSelectedGroupMembers] = useState<string[]>([]);
  const [groupParticipantNames, setGroupParticipantNames] = useState<Record<string, string>>({});
  const [groupAdmins, setGroupAdmins] = useState<Record<string, boolean>>({});
  const [groupCreatorId, setGroupCreatorId] = useState('');
  const [isManageGroupOpen, setIsManageGroupOpen] = useState(false);
  const [groupMemberDraft, setGroupMemberDraft] = useState<string[]>([]);
  const [updatingGroup, setUpdatingGroup] = useState(false);
  const [selectedSeenUserId, setSelectedSeenUserId] = useState<string | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadScrollRef = useRef<ScrollView | null>(null);

  const theme = APP_THEMES[themeMode];

  const selectedSeenUserName = useMemo(() => {
    if (!selectedSeenUserId) {
      return '';
    }

    return (
      groupParticipantNames[selectedSeenUserId] ||
      onlineUsers.find((entry) => entry.id === selectedSeenUserId)?.name ||
      'User'
    );
  }, [selectedSeenUserId, groupParticipantNames, onlineUsers]);

  const selectedSeenUserPresence = useMemo(() => {
    if (!selectedSeenUserId) {
      return '';
    }

    const match = onlineUsers.find((entry) => entry.id === selectedSeenUserId);
    if (!match) {
      return 'Offline';
    }

    return match.online ? 'Online' : formatLastSeen(match.lastSeen);
  }, [selectedSeenUserId, onlineUsers]);

  useEffect(() => {
    if (!auth) {
      setLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setLoading(false);
    });

    return unsubscribe;
  }, []);


  useEffect(() => {
    if (!db || !user) {
      return;
    }

    const profileRef = ref(db, `users/${user.uid}`);
    const name = user.email?.split('@')[0] || 'User';

    set(profileRef, {
      name,
      email: user.email || '',
      online: true,
      lastSeen: Date.now(),
    }).catch(() => null);

    const disconnect = onDisconnect(profileRef);
    disconnect
      .update({
        online: false,
        lastSeen: Date.now(),
      })
      .catch(() => null);

    return () => {
      disconnect.cancel().catch(() => null);
      update(profileRef, {
        online: false,
        lastSeen: Date.now(),
      }).catch(() => null);
    };
  }, [user]);

  const handleAuth = async () => {
    if (!auth) {
      return;
    }

    setPendingAuth(true);
    setAuthError('');

    try {
      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else {
        await createUserWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Authentication failed.';
      setAuthError(message);
    } finally {
      setPendingAuth(false);
    }
  };

  const handleSignOut = async () => {
    if (!auth || !user) {
      return;
    }

    if (db) {
      if (activeConversation) {
        await remove(ref(db, `typing/${activeConversation.id}/${user.uid}`)).catch(() => null);
      }

      await update(ref(db, `users/${user.uid}`), {
        online: false,
        lastSeen: Date.now(),
      }).catch(() => null);
    }

    await signOut(auth);
  };

  useEffect(() => {
    if (!db || !user) {
      return;
    }

    const usersRef = ref(db, 'users');
    const unsubscribe = onValue(usersRef, (snapshot) => {
      const value = snapshot.val() as
        | Record<string, { name?: string; online?: boolean; email?: string; lastSeen?: number }>
        | null;

      if (!value) {
        setOnlineUsers([]);
        return;
      }

      const nextUsers = Object.entries(value)
        .filter(([id]) => id !== user.uid)
        .map(([id, data]) => ({
          id,
          name: data.name?.trim() || data.email?.split('@')[0] || 'User',
          online: Boolean(data.online),
          lastSeen: typeof data.lastSeen === 'number' ? data.lastSeen : undefined,
        }))
        .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));

      setOnlineUsers(nextUsers);
    });

    return unsubscribe;
  }, [user]);

  useEffect(() => {
    if (!db || !user) {
      return;
    }

    const chatsQuery = dbQuery(ref(db, 'chats'), orderByChild('updatedAt'), limitToLast(100));

    const unsubscribe = onValue(
      chatsQuery,
      (snapshot) => {
        const value = snapshot.val() as
          | Record<
              string,
              {
                participants?: Record<string, boolean>;
                participantNames?: Record<string, string>;
                admins?: Record<string, boolean>;
                createdBy?: string;
                title?: string;
                isGroup?: boolean;
                message?: string;
                updatedAt?: number;
                unread?: number;
                unreadBy?: Record<string, boolean>;
              }
            >
          | null;

        if (!value) {
          setConversations([]);
          return;
        }

        const nextConversations = Object.entries(value)
          .filter(([, data]) => Boolean(data.participants?.[user.uid]))
          .map(([id, data]) => {
            const participants = data.participants || {};
            const participantNames = data.participantNames || {};
            const participantIds = Object.keys(participants);
            const peerIds = participantIds.filter((uid) => uid !== user.uid);
            const isGroup = Boolean(data.isGroup) || peerIds.length > 1;
            const peerId = isGroup ? '' : peerIds[0] || '';
            const updatedAt = typeof data.updatedAt === 'number' ? new Date(data.updatedAt) : null;

            const defaultGroupTitle = peerIds
              .map((uid) => participantNames[uid] || 'User')
              .slice(0, 3)
              .join(', ');

            const groupTitleSuffix = peerIds.length > 3 ? ` +${peerIds.length - 3}` : '';
            const conversationName = isGroup
              ? data.title?.trim() || `${defaultGroupTitle}${groupTitleSuffix}` || 'Group'
              : participantNames[peerId] || 'Unknown';
            const updatedAtValue = typeof data.updatedAt === 'number' ? data.updatedAt : 0;

            return {
              id,
              peerId,
              participantIds,
              isGroup,
              name: conversationName,
              message: data.message?.trim() || 'No message yet',
              unread: data.unreadBy?.[user.uid]
                ? 1
                : typeof data.unread === 'number'
                ? data.unread
                : 0,
              time: formatConversationTime(updatedAt),
              updatedAt: updatedAtValue,
              admins: data.admins || {},
              createdBy: data.createdBy || '',
              sortValue: updatedAtValue,
            };
          })
          .sort((a, b) => b.sortValue - a.sortValue)
          .map(({ sortValue: _sortValue, ...item }) => item);

        setConversations(nextConversations);
        setChatError('');
      },
      () => {
        setChatError('Realtime sync failed. Check Realtime Database rules.');
      }
    );

    return unsubscribe;
  }, [user]);

  const onlineMap = useMemo(() => {
    return new Map(onlineUsers.map((entry) => [entry.id, entry.online]));
  }, [onlineUsers]);

  const activePeerPresenceText = useMemo(() => {
    if (!activeConversation || activeConversation.isGroup || !activeConversation.peerId) {
      return '';
    }

    const peer = onlineUsers.find((entry) => entry.id === activeConversation.peerId);
    if (!peer) {
      return 'Offline';
    }

    return peer.online ? 'Online' : formatLastSeen(peer.lastSeen);
  }, [activeConversation, onlineUsers]);

  const visibleConversations = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return conversations
      .map((item) => {
        const latest = latestMessageByChat[item.id];
        const latestAt = latest?.updatedAt ?? item.updatedAt;
        const readCursor = readCursorByChat[item.id] ?? 0;
        const unreadCount = unreadCountByChat[item.id] ?? item.unread;
        const isActive = activeConversation?.id === item.id;
        if (!latest) {
          const fallbackUnread = isActive || readCursor >= latestAt ? 0 : unreadCount;
          return {
            ...item,
            unread: fallbackUnread,
          };
        }

        const hasUnseenLatest = !latest.seenByMe && !isActive && readCursor < latestAt;
        const effectiveUnread = hasUnseenLatest ? Math.max(1, unreadCount) : 0;

        return {
          ...item,
          message: latest.text || item.message,
          time: formatConversationTime(new Date(latest.updatedAt)),
          updatedAt: Math.max(item.updatedAt, latest.updatedAt),
          unread: effectiveUnread,
        };
      })
      .filter(
        (item) => item.name.toLowerCase().includes(query) || item.message.toLowerCase().includes(query)
      )
      .map((item) => ({
        ...item,
        online: onlineMap.get(item.peerId) ?? false,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [
    searchQuery,
    conversations,
    onlineMap,
    latestMessageByChat,
    unreadCountByChat,
    activeConversation?.id,
    readCursorByChat,
  ]);

  useEffect(() => {
    if (!db || conversations.length === 0) {
      setLatestMessageByChat({});
      setUnreadCountByChat({});
      return;
    }

    const database = db;

    const unsubscribers = conversations.map((chat) => {
      const latestQuery = dbQuery(
        ref(database, `messages/${chat.id}`),
        orderByChild('updatedAt'),
        limitToLast(100)
      );

      return onValue(latestQuery, (snapshot) => {
        const value = snapshot.val() as
          | Record<
              string,
              {
                text?: string;
                updatedAt?: number;
                seenBy?: Record<string, boolean>;
                senderId?: string;
              }
            >
          | null;

        if (!value) {
          setUnreadCountByChat((prev) => ({
            ...prev,
            [chat.id]: 0,
          }));
          return;
        }

        const entries = Object.entries(value).sort(
          (a, b) => (a[1]?.updatedAt ?? 0) - (b[1]?.updatedAt ?? 0)
        );
        const [, messageData] = entries[entries.length - 1] || [];
        const latestUpdatedAt = messageData?.updatedAt;
        if (typeof latestUpdatedAt !== 'number') {
          return;
        }

        const unseenCount = entries.filter(([, data]) => {
          if (data.senderId === user?.uid) {
            return false;
          }

          return !Boolean(user?.uid && data.seenBy?.[user.uid]);
        }).length;

        setLatestMessageByChat((prev) => ({
          ...prev,
          [chat.id]: {
            text: messageData?.text?.trim() || 'Message',
            updatedAt: latestUpdatedAt,
            seenByMe: Boolean(user?.uid && messageData?.seenBy?.[user.uid]),
          },
        }));
        setUnreadCountByChat((prev) => ({
          ...prev,
          [chat.id]: unseenCount,
        }));
      });
    });

    return () => {
      unsubscribers.forEach((unsubscribe) => unsubscribe());
    };
  }, [conversations, db, user?.uid]);

  useEffect(() => {
    if (!db || !user) {
      return;
    }

    const typingRootRef = ref(db, 'typing');
    const unsubscribe = onValue(typingRootRef, (snapshot) => {
      const value = snapshot.val() as
        | Record<string, Record<string, { name?: string; typing?: boolean; updatedAt?: number }>>
        | null;

      if (!value) {
        setTypingByChat({});
        return;
      }

      const next: Record<string, string[]> = {};

      Object.entries(value).forEach(([chatId, users]) => {
        const names = Object.entries(users)
          .filter(([uid, info]) => uid !== user.uid && Boolean(info.typing))
          .map(([, info]) => info.name?.trim() || 'Someone');

        if (names.length > 0) {
          next[chatId] = names;
        }
      });

      setTypingByChat(next);
    });

    return unsubscribe;
  }, [user]);

  useEffect(() => {
    if (!db || !user || !activeConversation) {
      return;
    }

    const typingRef = ref(db, `typing/${activeConversation.id}/${user.uid}`);
    const isTyping = composerText.trim().length > 0;

    if (!isTyping) {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }

      set(typingRef, {
        name: user.email?.split('@')[0] || 'Someone',
        typing: false,
        updatedAt: Date.now(),
      }).catch(() => null);
      return;
    }

    set(typingRef, {
      name: user.email?.split('@')[0] || 'Someone',
      typing: true,
      updatedAt: Date.now(),
    }).catch(() => null);

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = setTimeout(() => {
      set(typingRef, {
        name: user.email?.split('@')[0] || 'Someone',
        typing: false,
        updatedAt: Date.now(),
      }).catch(() => null);
    }, 1200);

    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }
    };
  }, [composerText, user, activeConversation]);

  useEffect(() => {
    if (!db || !user || !activeConversation) {
      return;
    }

    const database = db;

    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }

      set(ref(database, `typing/${activeConversation.id}/${user.uid}`), {
        name: user.email?.split('@')[0] || 'Someone',
        typing: false,
        updatedAt: Date.now(),
      }).catch(() => null);
    };
  }, [activeConversation, user]);

  useEffect(() => {
    if (!db || !activeConversation) {
      setMessages([]);
      return;
    }

    const messagesQuery = dbQuery(
      ref(db, `messages/${activeConversation.id}`),
      orderByChild('updatedAt'),
      limitToLast(100)
    );

    const unsubscribe = onValue(
      messagesQuery,
      (snapshot) => {
        const value = snapshot.val() as
          | Record<
              string,
              {
                text?: string;
                senderId?: string;
                senderName?: string;
                updatedAt?: number;
                editedAt?: number;
                seenBy?: Record<string, boolean>;
                reactions?: Record<string, Record<string, boolean>>;
                replyTo?: {
                  id?: string;
                  text?: string;
                  senderName?: string;
                };
              }
            >
          | null;

        if (!value) {
          setMessages([]);
          return;
        }

        const nextMessages = Object.entries(value)
          .map(([id, data]) => {
            const updatedAt = typeof data.updatedAt === 'number' ? new Date(data.updatedAt) : null;
            const sortValue = typeof data.updatedAt === 'number' ? data.updatedAt : 0;

            return {
              id,
              text: data.text?.trim() || '',
              senderId: data.senderId || '',
              senderName: data.senderName || 'Unknown',
              time: formatConversationTime(updatedAt),
              isEdited: typeof data.editedAt === 'number',
              sortValue,
              seenBy: data.seenBy || {},
              reactions: data.reactions || {},
              replyTo: data.replyTo?.id
                ? {
                    id: data.replyTo.id,
                    text: data.replyTo.text?.trim() || '',
                    senderName: data.replyTo.senderName?.trim() || 'Unknown',
                  }
                : undefined,
            };
          })
          .sort((a, b) => a.sortValue - b.sortValue);

        setMessages(nextMessages);
        setChatError('');
      },
      () => {
        setChatError('Realtime message sync failed. Check Realtime Database rules.');
      }
    );

    return unsubscribe;
  }, [activeConversation]);

  useEffect(() => {
    if (!db || !user || !activeConversation) {
      return;
    }

    update(ref(db, `chats/${activeConversation.id}/unreadBy`), {
      [user.uid]: false,
    }).catch(() => null);
  }, [activeConversation?.id, messages.length, user]);

  useEffect(() => {
    if (!db || !user || !activeConversation || messages.length === 0) {
      return;
    }

    const nextSeenUpdates: Record<string, boolean> = {};
    messages.forEach((item) => {
      if (item.senderId !== user.uid && !item.seenBy?.[user.uid]) {
        nextSeenUpdates[`${item.id}/seenBy/${user.uid}`] = true;
      }
    });

    if (Object.keys(nextSeenUpdates).length === 0) {
      return;
    }

    update(ref(db, `messages/${activeConversation.id}`), nextSeenUpdates).catch(() => null);

    const latestMessageAt = messages[messages.length - 1]?.sortValue;
    if (typeof latestMessageAt === 'number') {
      setReadCursorByChat((prev) => ({
        ...prev,
        [activeConversation.id]: Math.max(prev[activeConversation.id] ?? 0, latestMessageAt),
      }));
    }
  }, [messages, activeConversation?.id, user]);

  useEffect(() => {
    if (!activeConversation) {
      return;
    }

    const timeout = setTimeout(() => {
      threadScrollRef.current?.scrollToEnd({ animated: true });
    }, 50);

    return () => clearTimeout(timeout);
  }, [messages.length, activeConversation?.id]);

  useEffect(() => {
    if (!db || !activeConversation?.isGroup) {
      setGroupParticipantNames({});
      setGroupAdmins({});
      setGroupCreatorId('');
      return;
    }

    const chatRef = ref(db, `chats/${activeConversation.id}`);
    const unsubscribe = onValue(chatRef, (snapshot) => {
      const data = snapshot.val() as
        | {
            participants?: Record<string, boolean>;
            participantNames?: Record<string, string>;
            admins?: Record<string, boolean>;
            createdBy?: string;
            title?: string;
          }
        | null;

      if (!data) {
        return;
      }

      const participants = data.participants || {};
      const participantIds = Object.keys(participants);
      const participantNames = data.participantNames || {};
      setGroupParticipantNames(participantNames);
      setGroupAdmins(data.admins || {});
      setGroupCreatorId(data.createdBy || '');

      if (data.title?.trim()) {
        setActiveConversation((prev) =>
          prev && prev.id === activeConversation.id
            ? {
                ...prev,
                name: data.title?.trim() || prev.name,
                participantIds,
              }
            : prev
        );
      }
    });

    return unsubscribe;
  }, [activeConversation?.id, activeConversation?.isGroup]);

  const handleOpenConversation = async (peer: OnlineUser) => {
    if (!db || !user) {
      return;
    }

    const chatId = buildDirectChatId(user.uid, peer.id);
    const now = Date.now();
    const meName = user.email?.split('@')[0] || 'You';

    await update(ref(db, `chats/${chatId}`), {
      participants: {
        [user.uid]: true,
        [peer.id]: true,
      },
      participantNames: {
        [user.uid]: meName,
        [peer.id]: peer.name,
      },
      message: 'Say hi ??',
      updatedAt: now,
      unread: 0,
      unreadBy: {
        [user.uid]: false,
        [peer.id]: false,
      },
    });

    setActiveConversation({
      id: chatId,
      peerId: peer.id,
      participantIds: [user.uid, peer.id],
      isGroup: false,
      name: peer.name,
      message: 'Say hi ??',
      time: formatConversationTime(new Date(now)),
      updatedAt: now,
      unread: 0,
      online: peer.online,
    });
    setComposerText('');
    setEditingMessageId(null);
    setChatError('');
  };

  const handleStartEditMessage = (item: ChatMessage) => {
    setEditingMessageId(item.id);
    setComposerText(item.text);
  };

  const handleDeleteMessage = async (id: string) => {
    if (!db || !user || !activeConversation) {
      return;
    }

    try {
      await remove(ref(db, `messages/${activeConversation.id}/${id}`));
      if (editingMessageId === id) {
        setEditingMessageId(null);
        setComposerText('');
      }
    } catch {
      setChatError('Delete failed. Check your database rules.');
    }
  };

  const handleOpenMessageMenu = (item: ChatMessage) => {
    setContextMenuMessage(item);
  };

  const handleCloseMessageMenu = () => {
    setContextMenuMessage(null);
  };

  const handleReplyToMessage = (item: ChatMessage) => {
    setReplyTarget(item);
    setEditingMessageId(null);
    setContextMenuMessage(null);
  };

  const reactionChoices = ['👍', '❤️', '😂', '🔥'];

  const getSeenMemberIds = (item: ChatMessage) => {
    if (!activeConversation?.isGroup) {
      return [] as string[];
    }

    return activeConversation.participantIds.filter(
      (uid) => uid !== item.senderId && Boolean(item.seenBy?.[uid])
    );
  };

  const getReactionEntries = (item: ChatMessage) => {
    const reactions = item.reactions || {};
    return Object.entries(reactions)
      .map(([emoji, users]) => {
        const userIds = Object.keys(users || {}).filter((uid) => users?.[uid]);
        return {
          emoji,
          count: userIds.length,
          reactedByMe: Boolean(user && users?.[user.uid]),
        };
      })
      .filter((entry) => entry.count > 0)
      .sort((a, b) => b.count - a.count);
  };

  const handleToggleReaction = async (item: ChatMessage, emoji: string) => {
    if (!db || !user || !activeConversation) {
      return;
    }

    const alreadyReacted = Boolean(item.reactions?.[emoji]?.[user.uid]);
    const reactionUserRef = ref(
      db,
      `messages/${activeConversation.id}/${item.id}/reactions/${emoji}/${user.uid}`
    );

    try {
      if (alreadyReacted) {
        await remove(reactionUserRef);
      } else {
        await set(reactionUserRef, true);
      }
    } catch {
      setChatError('Could not update reaction. Check your database rules.');
    }
  };

  const toggleGroupMember = (uid: string) => {
    setSelectedGroupMembers((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const buildUnreadBy = (conversation: Conversation, senderId: string, isEdit: boolean) => {
    if (isEdit) {
      return {
        [senderId]: false,
      };
    }

    const nextUnread: Record<string, boolean> = {};
    conversation.participantIds.forEach((uid) => {
      nextUnread[uid] = uid !== senderId;
    });
    return nextUnread;
  };

  const isActiveGroupAdmin = Boolean(
    user && activeConversation?.isGroup && (groupAdmins[user.uid] || groupCreatorId === user.uid)
  );

  const openManageGroupModal = () => {
    if (!activeConversation?.isGroup || !user) {
      return;
    }

    if (!isActiveGroupAdmin) {
      setChatError('Only group admins can add or remove members.');
      return;
    }

    setGroupMemberDraft(activeConversation.participantIds);
    setIsManageGroupOpen(true);
    setChatError('');
  };

  const toggleGroupMemberDraft = (uid: string) => {
    if (!user) {
      return;
    }

    if (uid === user.uid) {
      return;
    }

    setGroupMemberDraft((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  const handleApplyGroupMembers = async () => {
    if (!db || !user || !activeConversation?.isGroup) {
      return;
    }

    if (!isActiveGroupAdmin) {
      setChatError('Only group admins can update members.');
      return;
    }

    if (groupMemberDraft.length < 3) {
      setChatError('A group chat must have at least 3 members.');
      return;
    }

    setUpdatingGroup(true);
    try {
      const memberNameMap = new Map(onlineUsers.map((entry) => [entry.id, entry.name]));
      const meName = user.email?.split('@')[0] || 'You';
      const participants = groupMemberDraft.reduce<Record<string, boolean>>((acc, uid) => {
        acc[uid] = true;
        return acc;
      }, {});

      const participantNames = groupMemberDraft.reduce<Record<string, string>>((acc, uid) => {
        acc[uid] =
          groupParticipantNames[uid] || (uid === user.uid ? meName : memberNameMap.get(uid) || 'User');
        return acc;
      }, {});

      const currentAdmins = Object.entries(groupAdmins)
        .filter(([uid, allowed]) => allowed && groupMemberDraft.includes(uid))
        .reduce<Record<string, boolean>>((acc, [uid]) => {
          acc[uid] = true;
          return acc;
        }, {});

      if (Object.keys(currentAdmins).length === 0) {
        currentAdmins[groupMemberDraft.includes(groupCreatorId) ? groupCreatorId : user.uid] = true;
      }

      await update(ref(db, `chats/${activeConversation.id}`), {
        participants,
        participantNames,
        admins: currentAdmins,
        unreadBy: groupMemberDraft.reduce<Record<string, boolean>>((acc, uid) => {
          acc[uid] = false;
          return acc;
        }, {}),
      });

      setActiveConversation((prev) =>
        prev
          ? {
              ...prev,
              participantIds: groupMemberDraft,
            }
          : prev
      );
      setIsManageGroupOpen(false);
      setChatError('');
    } catch {
      setChatError('Failed to update group members. Check database rules.');
    } finally {
      setUpdatingGroup(false);
    }
  };

  const handleCreateGroupChat = async () => {
    if (!db || !user) {
      return;
    }

    if (selectedGroupMembers.length < 2) {
      setChatError('Select at least 2 people to create a group chat.');
      return;
    }

    const now = Date.now();
    const meName = user.email?.split('@')[0] || 'You';
    const memberNameMap = new Map(onlineUsers.map((entry) => [entry.id, entry.name]));
    const participantIds = [user.uid, ...selectedGroupMembers];
    const participants = participantIds.reduce<Record<string, boolean>>((acc, uid) => {
      acc[uid] = true;
      return acc;
    }, {});
    const participantNames = participantIds.reduce<Record<string, string>>((acc, uid) => {
      acc[uid] = uid === user.uid ? meName : memberNameMap.get(uid) || 'User';
      return acc;
    }, {});

    const defaultTitle = selectedGroupMembers
      .map((uid) => memberNameMap.get(uid) || 'User')
      .slice(0, 3)
      .join(', ');

    const groupTitle = groupNameInput.trim() || `Group: ${defaultTitle}`;
    const chatRef = push(ref(db, 'chats'));
    const chatId = chatRef.key;

    if (!chatId) {
      setChatError('Unable to create group chat right now.');
      return;
    }

    await set(chatRef, {
      isGroup: true,
      title: groupTitle,
      createdBy: user.uid,
      admins: {
        [user.uid]: true,
      },
      participants,
      participantNames,
      message: 'Group created',
      updatedAt: now,
      unread: 0,
      unreadBy: participantIds.reduce<Record<string, boolean>>((acc, uid) => {
        acc[uid] = false;
        return acc;
      }, {}),
    });

    setActiveConversation({
      id: chatId,
      peerId: '',
      participantIds,
      isGroup: true,
      name: groupTitle,
      message: 'Group created',
      time: formatConversationTime(new Date(now)),
      updatedAt: now,
      unread: 0,
      online: false,
    });
    setComposerText('');
    setEditingMessageId(null);
    setReplyTarget(null);
    setGroupNameInput('');
    setSelectedGroupMembers([]);
    setIsCreateGroupOpen(false);
    setChatError('');
  };

  const getOutgoingStatusLabel = (item: ChatMessage) => {
    if (!user || !activeConversation || item.senderId !== user.uid) {
      return '';
    }

    if (activeConversation.isGroup || !activeConversation.peerId) {
      return '';
    }

    if (item.seenBy?.[activeConversation.peerId]) {
      return 'Seen';
    }

    const peerOnline = onlineMap.get(activeConversation.peerId) ?? false;
    return peerOnline ? 'Delivered' : 'Sent';
  };

  const handleSendMessage = async () => {
    if (!db || !user || !activeConversation) {
      return;
    }

    const message = composerText.trim();
    if (!message) {
      return;
    }

    setSending(true);
    setChatError('');
    let messageSaved = false;
    try {
      const now = Date.now();

      if (editingMessageId) {
        await update(ref(db, `messages/${activeConversation.id}/${editingMessageId}`), {
          text: message,
          updatedAt: now,
          editedAt: now,
        });
      } else {
        await push(ref(db, `messages/${activeConversation.id}`), {
          text: message,
          senderId: user.uid,
          senderName: user.email?.split('@')[0] || 'You',
          updatedAt: now,
          seenBy: {
            [user.uid]: true,
          },
          replyTo: replyTarget
            ? {
                id: replyTarget.id,
                text: replyTarget.text,
                senderName: replyTarget.senderName,
              }
            : null,
        });
      }

      messageSaved = true;

      setComposerText('');
      setEditingMessageId(null);
      setReplyTarget(null);

      setActiveConversation((prev) =>
        prev
          ? {
              ...prev,
              message,
              time: formatConversationTime(new Date(now)),
            }
          : prev
      );

      setConversations((prev) =>
        prev.map((item) =>
          item.id === activeConversation.id
            ? {
                ...item,
                message,
                time: formatConversationTime(new Date(now)),
              }
            : item
        )
      );

      try {
        await update(ref(db, `chats/${activeConversation.id}`), {
          message,
          updatedAt: now,
          unread: 0,
          unreadBy: buildUnreadBy(activeConversation, user.uid, Boolean(editingMessageId)),
        });
      } catch {
        setChatError('Message sent, but chat preview sync was blocked. Check chats write rules.');
      }
    } catch {
      setChatError(
        messageSaved
          ? 'Message sent, but some chat metadata updates failed.'
          : 'Message send failed. Verify Realtime Database is enabled.'
      );
    } finally {
      setSending(false);
    }
  };

  const renderChatHome = () => (
    <View style={[styles.messengerPage, { backgroundColor: theme.pageBg }]}> 
      <View style={styles.homeLayout}>
        {isSidebarOpen ? (
          <View style={[styles.sidebarPanel, { backgroundColor: theme.sidebarBg, borderColor: theme.border }]}> 
            <Text style={[styles.sidebarTitle, { color: theme.textPrimary }]}>Menu</Text>

            <Pressable
              style={[styles.sidebarAction, homeFeature === 'chats' && { backgroundColor: theme.sectionBg }]}
              onPress={() => setHomeFeature('chats')}
            >
              <Text style={[styles.sidebarActionText, { color: theme.textPrimary }]}>Chats</Text>
            </Pressable>
            <Pressable
              style={[styles.sidebarAction, homeFeature === 'online' && { backgroundColor: theme.sectionBg }]}
              onPress={() => setHomeFeature('online')}
            >
              <Text style={[styles.sidebarActionText, { color: theme.textPrimary }]}>Online People</Text>
            </Pressable>
            <Pressable
              style={[styles.sidebarAction, homeFeature === 'settings' && { backgroundColor: theme.sectionBg }]}
              onPress={() => setHomeFeature('settings')}
            >
              <Text style={[styles.sidebarActionText, { color: theme.textPrimary }]}>Settings</Text>
            </Pressable>

            <View style={[styles.sidebarDivider, { backgroundColor: theme.border }]} />

            <Pressable
              style={[styles.sidebarAction, { borderColor: theme.border, borderWidth: 1 }]}
              onPress={() => setThemeMode((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            >
              <Text style={[styles.sidebarActionText, { color: theme.textPrimary }]}>Theme: {themeMode}</Text>
            </Pressable>

            <Pressable
              style={[styles.sidebarAction, styles.sidebarLogoutAction]}
              onPress={handleSignOut}
            >
              <Text style={[styles.sidebarActionText, { color: theme.danger }]}>Log Out</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.homeMainPane}>
          <View style={styles.headerRow}>
            <Pressable
              style={[styles.menuButton, { backgroundColor: theme.accent }]}
              onPress={() => setIsSidebarOpen((prev) => !prev)}
            >
              <Text style={styles.menuButtonText}>{isSidebarOpen ? 'x' : '≡'}</Text>
            </Pressable>
            <Text style={[styles.pageTitle, { color: theme.textPrimary }]}>Chats</Text>
            <View style={styles.headerActions}>
              <Pressable
                style={[styles.headerActionBubble, { backgroundColor: theme.sectionBg }]}
                onPress={() => {
                  setChatError('');
                  setIsCreateGroupOpen(true);
                }}
              >
                <Text style={[styles.headerActionText, { color: theme.textPrimary }]}>+</Text>
              </Pressable>
              <View style={[styles.headerActionBubble, { backgroundColor: theme.sectionBg }]}> 
                <Text style={[styles.headerActionText, { color: theme.textPrimary }]}>
                  {onlineUsers.filter((u) => u.online).length}
                </Text>
              </View>
            </View>
          </View>

          <ScrollView
            style={styles.mainFeed}
            contentContainerStyle={styles.mainFeedContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {homeFeature !== 'settings' ? (
              <View style={styles.searchWrap}>
                <TextInput
                  style={[
                    styles.searchInput,
                    { backgroundColor: theme.inputBg, color: theme.textPrimary, borderColor: theme.inputBorder, borderWidth: 1 },
                  ]}
                  placeholder="Search messages"
                  placeholderTextColor={theme.textSecondary}
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                />
              </View>
            ) : null}

            {(homeFeature === 'chats' || homeFeature === 'online') && (
              <>
                <Text style={[styles.sectionLabel, { color: theme.textSecondary }]}>Online people</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.storiesWrap}
                >
                  {onlineUsers.length === 0 ? (
                    <Text style={[styles.emptyInlineText, { color: theme.textSecondary }]}>No one online right now</Text>
                  ) : (
                    onlineUsers.map((person) => (
                      <Pressable key={person.id} style={styles.storyItem} onPress={() => handleOpenConversation(person)}>
                        <View
                          style={[
                            styles.storyAvatar,
                            {
                              backgroundColor: person.online ? theme.avatarBg : theme.avatarBgMuted,
                            },
                          ]}
                        >
                          <Text style={[styles.storyInitial, { color: theme.avatarText }]}>
                            {person.name[0]?.toUpperCase() || '?'}
                          </Text>
                          {person.online ? (
                            <View
                              style={[
                                styles.storyOnlineDot,
                                { backgroundColor: theme.success, borderColor: theme.pageBg },
                              ]}
                            />
                          ) : null}
                        </View>
                        <Text style={[styles.storyLabel, { color: theme.textSecondary }]} numberOfLines={1}>
                          {person.name}
                        </Text>
                        <Text
                          style={[
                            styles.storyPresence,
                            { color: person.online ? theme.success : theme.textSecondary },
                          ]}
                          numberOfLines={1}
                        >
                          {person.online ? 'Online' : formatLastSeen(person.lastSeen)}
                        </Text>
                      </Pressable>
                    ))
                  )}
                </ScrollView>
              </>
            )}

            {chatError ? <Text style={[styles.chatError, { color: theme.danger }]}>{chatError}</Text> : null}

            {homeFeature === 'settings' ? (
              <View style={[styles.settingsCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}> 
                <Text style={[styles.settingsTitle, { color: theme.textPrimary }]}>Settings</Text>
                <Text style={[styles.settingsText, { color: theme.textSecondary }]}>Theme and account actions are available in the sidebar.</Text>
              </View>
            ) : homeFeature === 'chats' ? (
              <View style={styles.chatRows}>
                {visibleConversations.length === 0 ? (
                  <View style={styles.emptyState}>
                    <Text style={[styles.emptyStateTitle, { color: theme.textPrimary }]}>No chats yet</Text>
                    <Text style={[styles.emptyStateText, { color: theme.textSecondary }]}>Tap an online user above to start chatting.</Text>
                  </View>
                ) : (
                  visibleConversations.map((item) => (
                    <Pressable
                      style={[styles.conversationRow, item.unread > 0 && styles.conversationRowUnread]}
                      key={item.id}
                      onPress={async () => {
                        setActiveConversation(item);
                        setComposerText('');
                        setEditingMessageId(null);
                        const now = Date.now();
                        setReadCursorByChat((prev) => ({
                          ...prev,
                          [item.id]: Math.max(prev[item.id] ?? 0, now),
                        }));
                        setConversations((prev) =>
                          prev.map((entry) =>
                            entry.id === item.id
                              ? {
                                  ...entry,
                                  unread: 0,
                                }
                              : entry
                          )
                        );
                        setLatestMessageByChat((prev) =>
                          prev[item.id]
                            ? {
                                ...prev,
                                [item.id]: {
                                  ...prev[item.id],
                                  seenByMe: true,
                                },
                              }
                            : prev
                        );
                        if (db && user) {
                          await update(ref(db, `chats/${item.id}/unreadBy`), {
                            [user.uid]: false,
                          }).catch(() => null);
                        }
                      }}
                    >
                      <View style={styles.conversationAvatarWrap}>
                        <View
                          style={[
                            styles.conversationAvatar,
                            {
                              backgroundColor: item.isGroup ? theme.avatarBg : theme.avatarBgMuted,
                              borderColor: item.isGroup ? theme.accent : 'transparent',
                              borderWidth: item.isGroup ? 1 : 0,
                            },
                          ]}
                        >
                          <Text style={[styles.conversationInitial, { color: theme.avatarText }]}>
                            {buildAvatarInitials(item.name, item.isGroup)}
                          </Text>
                        </View>
                        {!item.isGroup && item.online ? (
                          <View
                            style={[
                              styles.onlineDot,
                              { backgroundColor: theme.success, borderColor: theme.pageBg },
                            ]}
                          />
                        ) : null}
                      </View>

                      <View style={styles.conversationBody}>
                        <View style={styles.conversationMetaRow}>
                          <Text style={[styles.conversationName, { color: theme.textPrimary }]} numberOfLines={1}>
                            {item.name}
                          </Text>
                          <Text style={[styles.conversationTime, { color: theme.textSecondary }]}>{item.time}</Text>
                        </View>
                        {typingByChat[item.id]?.length ? (
                          <Text style={[styles.conversationTyping, { color: theme.accent }]} numberOfLines={1}>
                            {typingByChat[item.id][0]}
                            {typingByChat[item.id].length > 1
                              ? ` and ${typingByChat[item.id].length - 1} others`
                              : ''}{' '}
                            typing...
                          </Text>
                        ) : (
                          <Text
                            style={[
                              styles.conversationMessage,
                              { color: theme.textSecondary },
                              item.unread > 0 ? styles.conversationMessageUnread : undefined,
                            ]}
                            numberOfLines={1}
                          >
                            {item.message}
                          </Text>
                        )}
                      </View>

                      {item.unread > 0 ? (
                        <View style={[styles.unreadBubble, { backgroundColor: theme.accent }]}> 
                          <Text style={styles.unreadText}>{item.unread}</Text>
                        </View>
                      ) : null}
                    </Pressable>
                  ))
                )}
              </View>
            ) : null}
          </ScrollView>

          <Modal
            transparent
            animationType="fade"
            visible={isCreateGroupOpen}
            onRequestClose={() => setIsCreateGroupOpen(false)}
          >
            <Pressable
              style={styles.menuOverlay}
              onPress={() => {
                setIsCreateGroupOpen(false);
              }}
            >
              <Pressable
                style={[styles.menuCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}
                onPress={() => undefined}
              >
                <Text style={[styles.menuTitle, { color: theme.textPrimary }]}>Create Group Chat</Text>

                <View style={styles.groupModalBody}>
                  <View style={[styles.groupHero, { backgroundColor: theme.sectionBg, borderColor: theme.border }]}>
                    <Text style={[styles.groupHeroTitle, { color: theme.textPrimary }]}>Start A New Circle</Text>
                    <Text style={[styles.groupHeroText, { color: theme.textSecondary }]}>Pick people, name it, and launch your group conversation.</Text>
                  </View>

                  <TextInput
                    style={[
                      styles.groupNameInput,
                      {
                        backgroundColor: theme.inputBg,
                        borderColor: theme.inputBorder,
                        color: theme.textPrimary,
                      },
                    ]}
                    placeholder="Group name (optional)"
                    placeholderTextColor={theme.textSecondary}
                    value={groupNameInput}
                    onChangeText={setGroupNameInput}
                  />

                  <View style={styles.groupModalHeaderRow}>
                    <Text style={[styles.groupModalLabel, { color: theme.textSecondary }]}>Pick members</Text>
                    <Text style={[styles.groupCountBadge, { color: theme.accent, borderColor: theme.border }]}> 
                      {selectedGroupMembers.length} selected
                    </Text>
                  </View>

                  {selectedGroupMembers.length > 0 ? (
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.groupSelectedChips}>
                      {selectedGroupMembers.map((uid) => {
                        const label = onlineUsers.find((entry) => entry.id === uid)?.name || 'User';
                        return (
                          <Pressable
                            key={uid}
                            style={[styles.groupChip, { backgroundColor: theme.sectionBg, borderColor: theme.border }]}
                            onPress={() => toggleGroupMember(uid)}
                          >
                            <Text style={[styles.groupChipText, { color: theme.textPrimary }]}>{label}</Text>
                            <Text style={[styles.groupChipRemove, { color: theme.danger }]}> x</Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  ) : null}

                  <ScrollView style={styles.groupMembersList}>
                    {onlineUsers.length === 0 ? (
                      <Text style={[styles.groupEmptyText, { color: theme.textSecondary }]}>No users found.</Text>
                    ) : (
                      onlineUsers.map((person) => {
                        const selected = selectedGroupMembers.includes(person.id);
                        return (
                          <Pressable
                            key={person.id}
                            style={[
                              styles.groupMemberRow,
                              {
                                borderColor: theme.border,
                                backgroundColor: selected ? theme.sectionBg : 'transparent',
                              },
                            ]}
                            onPress={() => toggleGroupMember(person.id)}
                          >
                            <Text style={[styles.groupMemberName, { color: theme.textPrimary }]}>{person.name}</Text>
                            <Text style={[styles.groupMemberState, { color: selected ? theme.accent : theme.textSecondary }]}>
                              {selected ? 'Selected' : 'Tap to add'}
                            </Text>
                          </Pressable>
                        );
                      })
                    )}
                  </ScrollView>

                  <View style={styles.groupActionsRow}>
                    <Pressable style={styles.groupActionButton} onPress={() => setIsCreateGroupOpen(false)}>
                      <Text style={[styles.groupActionText, { color: theme.textSecondary }]}>Cancel</Text>
                    </Pressable>
                    <Pressable
                      style={[
                        styles.groupActionButton,
                        { backgroundColor: selectedGroupMembers.length >= 2 ? theme.accent : theme.textSecondary },
                      ]}
                      onPress={handleCreateGroupChat}
                      disabled={selectedGroupMembers.length < 2}
                    >
                      <Text style={[styles.groupActionText, { color: '#ffffff' }]}>Create</Text>
                    </Pressable>
                  </View>
                </View>
              </Pressable>
            </Pressable>
          </Modal>
        </View>
      </View>
    </View>
  );

  const renderThreadView = () => (
    <View style={[styles.messengerPage, { backgroundColor: theme.pageBg }]}>
      <View style={styles.threadHeaderRow}>
        <Pressable
          onPress={() => {
            setActiveConversation(null);
            setComposerText('');
            setEditingMessageId(null);
          }}
        >
          <Text style={[styles.threadBackText, { color: theme.accent }]}>Back</Text>
        </Pressable>
        <Text style={[styles.threadTitle, { color: theme.textPrimary }]} numberOfLines={1}>
          {activeConversation?.name}
        </Text>
        {activeConversation?.isGroup ? (
          <Pressable
            style={[styles.groupManageButton, { borderColor: theme.border, backgroundColor: theme.sectionBg }]}
            onPress={openManageGroupModal}
          >
            <Text style={[styles.groupManageButtonText, { color: isActiveGroupAdmin ? theme.accent : theme.textSecondary }]}> 
              {isActiveGroupAdmin ? 'Manage' : 'Member'}
            </Text>
          </Pressable>
        ) : (
          <View style={styles.threadHeaderSpacer} />
        )}
      </View>
      {activePeerPresenceText ? (
        <Text style={[styles.threadPresenceText, { color: theme.textSecondary }]}>{activePeerPresenceText}</Text>
      ) : null}
      {activeConversation?.isGroup ? (
        <Text style={[styles.groupThreadMeta, { color: theme.textSecondary }]}>
          {activeConversation.participantIds.length} members
          {isActiveGroupAdmin ? ' · You are admin' : ''}
        </Text>
      ) : null}

      <ScrollView
        ref={(node) => {
          threadScrollRef.current = node;
        }}
        style={styles.mainFeed}
        contentContainerStyle={styles.threadFeedContent}
        onContentSizeChange={() => {
          threadScrollRef.current?.scrollToEnd({ animated: true });
        }}
      >
        {messages.length === 0 ? (
          <View style={styles.emptyState}>
            <Text style={styles.emptyStateTitle}>No messages yet</Text>
            <Text style={styles.emptyStateText}>Send the first message in this conversation.</Text>
          </View>
        ) : (
          messages.map((item) => {
            const isMine = item.senderId === user?.uid;
            const outgoingStatus = getOutgoingStatusLabel(item);
            const seenMemberIds = getSeenMemberIds(item);
            const reactionEntries = getReactionEntries(item);
            return (
              <View
                key={item.id}
                style={[styles.messageBubbleWrap, isMine ? styles.messageBubbleWrapMine : undefined]}
                onStartShouldSetResponder={() => true}
                onMoveShouldSetResponder={() => true}
                onResponderGrant={(event) => {
                  const x = event.nativeEvent.pageX;
                  const y = event.nativeEvent.pageY;
                  (event.currentTarget as unknown as { __swipeX?: number; __swipeY?: number; __swipeDone?: boolean }).__swipeX =
                    x;
                  (event.currentTarget as unknown as { __swipeX?: number; __swipeY?: number; __swipeDone?: boolean }).__swipeY =
                    y;
                  (event.currentTarget as unknown as { __swipeX?: number; __swipeY?: number; __swipeDone?: boolean }).__swipeDone =
                    false;
                }}
                onResponderMove={(event) => {
                  const target = event.currentTarget as unknown as {
                    __swipeX?: number;
                    __swipeY?: number;
                    __swipeDone?: boolean;
                  };
                  const startX = target.__swipeX ?? event.nativeEvent.pageX;
                  const startY = target.__swipeY ?? event.nativeEvent.pageY;
                  const dx = event.nativeEvent.pageX - startX;
                  const dy = Math.abs(event.nativeEvent.pageY - startY);

                  if (!target.__swipeDone && dx > 42 && dy < 28) {
                    target.__swipeDone = true;
                    handleReplyToMessage(item);
                  }
                }}
              >
                <Pressable
                  delayLongPress={220}
                  onLongPress={() => handleOpenMessageMenu(item)}
                  style={[
                    styles.messageBubble,
                    { backgroundColor: isMine ? theme.threadBubbleMine : theme.threadBubbleOther },
                  ]}
                >
                  {item.replyTo ? (
                    <View style={[styles.replySnippet, { borderLeftColor: theme.accent, backgroundColor: theme.sectionBg }]}> 
                      <Text style={[styles.replySnippetAuthor, { color: theme.accent }]} numberOfLines={1}>
                        Replying to {item.replyTo.senderName}
                      </Text>
                      <Text style={[styles.replySnippetText, { color: theme.textSecondary }]} numberOfLines={1}>
                        {item.replyTo.text}
                      </Text>
                    </View>
                  ) : null}
                  <Text style={[styles.messageSender, { color: theme.textSecondary }]}> 
                    {isMine ? 'You' : item.senderName}
                  </Text>
                  <Text style={[styles.messageText, { color: theme.textPrimary }]}>{item.text}</Text>
                  <Text style={[styles.messageMeta, { color: theme.textSecondary }]}>
                    {item.time}
                    {item.isEdited ? ' (edited)' : ''}
                    {outgoingStatus ? ` · ${outgoingStatus}` : ''}
                  </Text>

                  {reactionEntries.length > 0 ? (
                    <View style={styles.reactionsRow}>
                      {reactionEntries.map((entry) => (
                        <Pressable
                          key={`${item.id}-${entry.emoji}`}
                          style={[
                            styles.reactionChip,
                            {
                              borderColor: entry.reactedByMe ? theme.accent : theme.border,
                              backgroundColor: entry.reactedByMe ? theme.sectionBg : 'transparent',
                            },
                          ]}
                          onPress={() => handleToggleReaction(item, entry.emoji)}
                        >
                          <Text style={styles.reactionEmoji}>{entry.emoji}</Text>
                          <Text style={[styles.reactionCount, { color: theme.textSecondary }]}>{entry.count}</Text>
                        </Pressable>
                      ))}
                    </View>
                  ) : null}

                  {activeConversation?.isGroup && seenMemberIds.length > 0 ? (
                    <View style={styles.seenRow}>
                      <Text style={[styles.seenRowLabel, { color: theme.textSecondary }]}>Seen by</Text>
                      <View style={styles.seenAvatarsWrap}>
                        {seenMemberIds.slice(0, 5).map((uid) => {
                          const seenName = groupParticipantNames[uid] || 'User';
                          return (
                            <Pressable
                              key={`${item.id}-seen-${uid}`}
                              style={[styles.seenAvatar, { backgroundColor: theme.avatarBgMuted, borderColor: theme.pageBg }]}
                              onPress={() => setSelectedSeenUserId(uid)}
                            >
                              <Text style={[styles.seenAvatarText, { color: theme.avatarText }]}> 
                                {buildAvatarInitials(seenName, false)}
                              </Text>
                            </Pressable>
                          );
                        })}
                        {seenMemberIds.length > 5 ? (
                          <Text style={[styles.seenOverflowText, { color: theme.textSecondary }]}>+{seenMemberIds.length - 5}</Text>
                        ) : null}
                      </View>
                    </View>
                  ) : null}
                </Pressable>
              </View>
            );
          })
        )}
      </ScrollView>

      {chatError ? <Text style={[styles.chatError, { color: theme.danger }]}>{chatError}</Text> : null}

      {activeConversation && typingByChat[activeConversation.id]?.length ? (
        <Text style={[styles.typingTextBottom, { color: theme.accent }]}> 
          {typingByChat[activeConversation.id][0]}
          {typingByChat[activeConversation.id].length > 1
            ? ` and ${typingByChat[activeConversation.id].length - 1} others`
            : ''}{' '}
          typing...
        </Text>
      ) : null}

      {replyTarget ? (
        <View style={[styles.replyDock, { backgroundColor: theme.sectionBg, borderColor: theme.border }]}> 
          <View style={styles.replyDockBody}>
            <Text style={[styles.replyDockTitle, { color: theme.accent }]} numberOfLines={1}>
              Replying to {replyTarget.senderName}
            </Text>
            <Text style={[styles.replyDockText, { color: theme.textSecondary }]} numberOfLines={1}>
              {replyTarget.text}
            </Text>
          </View>
          <Pressable onPress={() => setReplyTarget(null)}>
            <Text style={[styles.replyDockCancel, { color: theme.textSecondary }]}>x</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.composerDock}>
        <TextInput
          style={[
            styles.composerInput,
            { backgroundColor: theme.inputBg, borderColor: theme.inputBorder, color: theme.textPrimary },
          ]}
          placeholder="Type a message..."
          placeholderTextColor={theme.textSecondary}
          value={composerText}
          onChangeText={setComposerText}
          onSubmitEditing={handleSendMessage}
        />
        <Pressable
          style={[
            styles.sendButton,
            { backgroundColor: theme.accent },
            (sending || !composerText.trim()) && [styles.sendButtonDisabled, { backgroundColor: theme.textSecondary }],
          ]}
          onPress={handleSendMessage}
          disabled={sending || !composerText.trim()}
        >
          <Text style={styles.sendButtonText}>{sending ? '...' : editingMessageId ? 'Update' : 'Send'}</Text>
        </Pressable>
      </View>

      <Modal transparent animationType="fade" visible={Boolean(contextMenuMessage)} onRequestClose={handleCloseMessageMenu}>
        <Pressable style={styles.menuOverlay} onPress={handleCloseMessageMenu}>
          <View style={[styles.menuCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}> 
            <Text style={[styles.menuTitle, { color: theme.textPrimary }]}>Message Options</Text>
            <View style={styles.menuReactionsRow}>
              {reactionChoices.map((emoji) => (
                <Pressable
                  key={`menu-react-${emoji}`}
                  style={[styles.menuReactionButton, { borderColor: theme.border, backgroundColor: theme.sectionBg }]}
                  onPress={async () => {
                    if (contextMenuMessage) {
                      await handleToggleReaction(contextMenuMessage, emoji);
                    }
                    handleCloseMessageMenu();
                  }}
                >
                  <Text style={styles.menuReactionText}>{emoji}</Text>
                </Pressable>
              ))}
            </View>
            <Pressable style={styles.menuAction} onPress={() => contextMenuMessage && handleReplyToMessage(contextMenuMessage)}>
              <Text style={[styles.menuActionText, { color: theme.accent }]}>Reply</Text>
            </Pressable>
            {contextMenuMessage?.senderId === user?.uid ? (
              <>
                <Pressable
                  style={styles.menuAction}
                  onPress={() => {
                    if (contextMenuMessage) {
                      handleStartEditMessage(contextMenuMessage);
                    }
                    handleCloseMessageMenu();
                  }}
                >
                  <Text style={[styles.menuActionText, { color: theme.accent }]}>Edit</Text>
                </Pressable>
                <Pressable
                  style={styles.menuAction}
                  onPress={async () => {
                    if (contextMenuMessage) {
                      await handleDeleteMessage(contextMenuMessage.id);
                    }
                    handleCloseMessageMenu();
                  }}
                >
                  <Text style={[styles.menuActionText, { color: theme.danger }]}>Delete</Text>
                </Pressable>
              </>
            ) : null}
            <Pressable style={styles.menuAction} onPress={handleCloseMessageMenu}>
              <Text style={[styles.menuActionText, { color: theme.textSecondary }]}>Cancel</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      <Modal transparent animationType="fade" visible={isManageGroupOpen} onRequestClose={() => setIsManageGroupOpen(false)}>
        <Pressable style={styles.menuOverlay} onPress={() => setIsManageGroupOpen(false)}>
          <Pressable style={[styles.menuCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]} onPress={() => undefined}>
            <Text style={[styles.menuTitle, { color: theme.textPrimary }]}>Manage Group Members</Text>
            <View style={styles.groupModalBody}>
              <Text style={[styles.groupModalLabel, { color: theme.textSecondary }]}>Tap members to add/remove</Text>
              <ScrollView style={styles.groupMembersList}>
                {[
                  ...new Set([
                    ...(activeConversation?.participantIds || []),
                    ...onlineUsers.map((entry) => entry.id),
                  ]),
                ].map((uid) => {
                  const selected = groupMemberDraft.includes(uid);
                  const name =
                    groupParticipantNames[uid] ||
                    onlineUsers.find((entry) => entry.id === uid)?.name ||
                    (uid === user?.uid ? 'You' : 'User');
                  const isSelf = uid === user?.uid;
                  return (
                    <Pressable
                      key={uid}
                      style={[
                        styles.groupMemberRow,
                        {
                          borderColor: theme.border,
                          backgroundColor: selected ? theme.sectionBg : 'transparent',
                          opacity: isSelf ? 0.65 : 1,
                        },
                      ]}
                      onPress={() => toggleGroupMemberDraft(uid)}
                    >
                      <Text style={[styles.groupMemberName, { color: theme.textPrimary }]}>{name}</Text>
                      <Text style={[styles.groupMemberState, { color: selected ? theme.accent : theme.textSecondary }]}>
                        {isSelf ? 'You (required)' : selected ? 'Included' : 'Not in group'}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <View style={styles.groupActionsRow}>
                <Pressable style={styles.groupActionButton} onPress={() => setIsManageGroupOpen(false)}>
                  <Text style={[styles.groupActionText, { color: theme.textSecondary }]}>Cancel</Text>
                </Pressable>
                <Pressable
                  style={[styles.groupActionButton, { backgroundColor: updatingGroup ? theme.textSecondary : theme.accent }]}
                  onPress={handleApplyGroupMembers}
                  disabled={updatingGroup}
                >
                  <Text style={[styles.groupActionText, { color: '#fff' }]}>{updatingGroup ? 'Saving...' : 'Save'}</Text>
                </Pressable>
              </View>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <Modal
        transparent
        animationType="fade"
        visible={Boolean(selectedSeenUserId)}
        onRequestClose={() => setSelectedSeenUserId(null)}
      >
        <Pressable style={styles.menuOverlay} onPress={() => setSelectedSeenUserId(null)}>
          <Pressable
            style={[styles.seenInfoCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}
            onPress={() => undefined}
          >
            <View style={[styles.seenInfoAvatar, { backgroundColor: theme.avatarBgMuted, borderColor: theme.pageBg }]}> 
              <Text style={[styles.seenInfoAvatarText, { color: theme.avatarText }]}>
                {buildAvatarInitials(selectedSeenUserName, false)}
              </Text>
            </View>
            <Text style={[styles.seenInfoName, { color: theme.textPrimary }]}>{selectedSeenUserName}</Text>
            <Text style={[styles.seenInfoPresence, { color: theme.textSecondary }]}>{selectedSeenUserPresence}</Text>
            <Pressable
              style={[styles.seenInfoCloseBtn, { borderColor: theme.border, backgroundColor: theme.sectionBg }]}
              onPress={() => setSelectedSeenUserId(null)}
            >
              <Text style={[styles.seenInfoCloseText, { color: theme.textPrimary }]}>Close</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );

  const renderContent = () => {
    if (!hasFirebaseConfig || !auth) {
      return (
        <View style={styles.centeredCard}>
          <Text style={styles.setupTitle}>Firebase Config Required</Text>
          <Text style={styles.setupText}>
            Add your EXPO_PUBLIC_FIREBASE_* keys to a .env file based on .env.example, then restart Expo.
          </Text>
        </View>
      );
    }

    if (loading) {
      return (
        <View style={styles.centeredCard}>
          <Text style={styles.setupTitle}>Loading session...</Text>
        </View>
      );
    }

    if (!user) {
      return (
        <KeyboardAvoidingView
          style={styles.authWrap}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Text style={styles.brand}>DisChat</Text>
          <Text style={styles.subtitle}>Secure chat starter with Firebase authentication.</Text>

          <View style={styles.modeRow}>
            <Pressable
              style={[styles.modeButton, mode === 'login' && styles.modeButtonActive]}
              onPress={() => setMode('login')}
            >
              <Text style={[styles.modeText, mode === 'login' && styles.modeTextActive]}>Log In</Text>
            </Pressable>
            <Pressable
              style={[styles.modeButton, mode === 'register' && styles.modeButtonActive]}
              onPress={() => setMode('register')}
            >
              <Text style={[styles.modeText, mode === 'register' && styles.modeTextActive]}>Register</Text>
            </Pressable>
          </View>

          <TextInput
            style={styles.input}
            placeholder="Email"
            placeholderTextColor="#a0a7b7"
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
          />
          <TextInput
            style={styles.input}
            placeholder="Password"
            placeholderTextColor="#a0a7b7"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
          />

          {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

          <Pressable style={styles.primaryButton} onPress={handleAuth} disabled={pendingAuth}>
            <Text style={styles.primaryButtonText}>
              {pendingAuth ? 'Please wait...' : mode === 'login' ? 'Log In' : 'Create Account'}
            </Text>
          </Pressable>
        </KeyboardAvoidingView>
      );
    }

    return (
      <KeyboardAvoidingView
        style={styles.chatKeyboardAvoid}
        behavior={Platform.OS === 'ios' ? 'padding' : Platform.OS === 'android' ? 'height' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
      >
        {activeConversation ? renderThreadView() : renderChatHome()}
      </KeyboardAvoidingView>
    );
  };

  return (
    <SafeAreaProvider>
      <SafeAreaView style={[styles.page, { backgroundColor: theme.pageBg }]} edges={['top', 'bottom']}>
        <StatusBar style={themeMode === 'dark' ? 'light' : 'dark'} />
        {renderContent()}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    backgroundColor: '#0b1621',
  },
  authWrap: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    gap: 12,
  },
  chatKeyboardAvoid: {
    flex: 1,
  },
  brand: {
    color: '#f5f7fc',
    fontSize: 34,
    fontWeight: '800',
  },
  subtitle: {
    color: '#98a5bd',
    marginBottom: 12,
  },
  modeRow: {
    flexDirection: 'row',
    backgroundColor: '#162536',
    borderRadius: 12,
    padding: 4,
    marginBottom: 8,
  },
  modeButton: {
    flex: 1,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  modeButtonActive: {
    backgroundColor: '#1982ff',
  },
  modeText: {
    color: '#b4bfd1',
    fontWeight: '600',
  },
  modeTextActive: {
    color: '#ffffff',
  },
  input: {
    backgroundColor: '#162536',
    borderColor: '#26435d',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    color: '#f5f7fc',
  },
  errorText: {
    color: '#ff8e94',
  },
  primaryButton: {
    backgroundColor: '#1982ff',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  primaryButtonText: {
    color: '#ffffff',
    fontWeight: '700',
  },
  centeredCard: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 24,
    gap: 10,
  },
  setupTitle: {
    color: '#f5f7fc',
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
  },
  setupText: {
    color: '#9ba8be',
    textAlign: 'center',
    lineHeight: 22,
  },
  messengerPage: {
    flex: 1,
    paddingHorizontal: 14,
    paddingTop: 4,
    backgroundColor: '#0b1621',
  },
  homeLayout: {
    flex: 1,
    flexDirection: 'row',
    gap: 10,
  },
  homeMainPane: {
    flex: 1,
  },
  sidebarPanel: {
    width: 138,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 10,
    gap: 8,
  },
  sidebarTitle: {
    fontSize: 16,
    fontWeight: '800',
    marginBottom: 2,
  },
  sidebarAction: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  sidebarActionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  sidebarDivider: {
    height: 1,
    marginVertical: 4,
  },
  sidebarLogoutAction: {
    marginTop: 'auto',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  menuButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuButtonText: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '800',
    lineHeight: 18,
  },
  profileButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#1982ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileButtonText: {
    color: '#fff',
    fontWeight: '800',
  },
  pageTitle: {
    flex: 1,
    marginLeft: 10,
    color: '#f5f7fc',
    fontSize: 30,
    fontWeight: '800',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 8,
  },
  threadHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  threadBackText: {
    color: '#7fb4ff',
    fontSize: 14,
    fontWeight: '700',
  },
  threadTitle: {
    flex: 1,
    textAlign: 'center',
    color: '#f5f7fc',
    fontSize: 18,
    fontWeight: '700',
    marginHorizontal: 8,
  },
  threadHeaderSpacer: {
    width: 36,
  },
  groupManageButton: {
    minWidth: 70,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    alignItems: 'center',
  },
  groupManageButtonText: {
    fontSize: 12,
    fontWeight: '700',
  },
  groupThreadMeta: {
    fontSize: 12,
    marginBottom: 6,
  },
  threadPresenceText: {
    fontSize: 12,
    marginBottom: 4,
  },
  headerActionBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#18293c',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerActionText: {
    color: '#eaf1ff',
    fontSize: 14,
    fontWeight: '700',
  },
  sectionLabel: {
    color: '#9cb0cb',
    marginTop: 10,
    marginBottom: 4,
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  searchWrap: {
    marginTop: 12,
  },
  mainFeed: {
    flex: 1,
  },
  mainFeedContent: {
    paddingBottom: 40,
  },
  threadFeedContent: {
    paddingBottom: 16,
    gap: 8,
  },
  chatError: {
    color: '#ff8e94',
    fontSize: 12,
    marginTop: 2,
  },
  typingText: {
    color: '#7fb4ff',
    fontSize: 12,
    marginTop: 4,
  },
  typingTextBottom: {
    color: '#7fb4ff',
    fontSize: 12,
    marginTop: 4,
    marginBottom: 6,
  },
  searchInput: {
    backgroundColor: '#18293c',
    borderRadius: 16,
    color: '#f5f7fc',
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  storiesWrap: {
    paddingTop: 8,
    paddingBottom: 2,
    paddingRight: 8,
    gap: 12,
  },
  storyItem: {
    width: 70,
    alignItems: 'center',
    gap: 6,
  },
  storyAvatar: {
    width: 58,
    height: 58,
    borderRadius: 29,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  storyOnlineDot: {
    position: 'absolute',
    right: 3,
    bottom: 3,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#3ad57d',
    borderWidth: 2,
    borderColor: '#0b1621',
  },
  storyInitial: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 18,
  },
  storyLabel: {
    color: '#c7d3e8',
    fontSize: 12,
    textAlign: 'center',
  },
  storyPresence: {
    marginTop: -2,
    fontSize: 10,
    textAlign: 'center',
  },
  emptyInlineText: {
    color: '#92a0b8',
    fontSize: 12,
    paddingVertical: 18,
  },
  chatRows: {
    marginTop: 0,
  },
  messageBubbleWrap: {
    alignItems: 'flex-start',
    marginBottom: 8,
  },
  messageBubbleWrapMine: {
    alignItems: 'flex-end',
  },
  messageBubble: {
    maxWidth: '82%',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#15273a',
  },
  messageBubbleMine: {
    backgroundColor: '#1f5fa8',
  },
  messageSender: {
    color: '#d8e4f8',
    fontSize: 12,
    marginBottom: 3,
    fontWeight: '700',
  },
  messageText: {
    color: '#f5f7fc',
    fontSize: 14,
  },
  messageMeta: {
    color: '#9bb0cb',
    fontSize: 11,
    marginTop: 6,
  },
  replySnippet: {
    borderLeftWidth: 3,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    marginBottom: 7,
  },
  replySnippetAuthor: {
    fontSize: 11,
    fontWeight: '700',
  },
  replySnippetText: {
    marginTop: 2,
    fontSize: 12,
  },
  reactionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 8,
  },
  reactionChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  reactionEmoji: {
    fontSize: 12,
  },
  reactionCount: {
    fontSize: 11,
    fontWeight: '700',
  },
  menuReactionsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 14,
    paddingBottom: 8,
  },
  menuReactionButton: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  menuReactionText: {
    fontSize: 16,
  },
  seenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
  },
  seenRowLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  seenAvatarsWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  seenAvatar: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seenAvatarText: {
    fontSize: 9,
    fontWeight: '700',
  },
  seenOverflowText: {
    fontSize: 11,
    fontWeight: '600',
  },
  seenInfoCard: {
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 18,
    paddingVertical: 16,
    alignItems: 'center',
    gap: 8,
  },
  seenInfoAvatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  seenInfoAvatarText: {
    fontSize: 22,
    fontWeight: '800',
  },
  seenInfoName: {
    fontSize: 18,
    fontWeight: '800',
  },
  seenInfoPresence: {
    fontSize: 13,
  },
  seenInfoCloseBtn: {
    marginTop: 4,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  seenInfoCloseText: {
    fontSize: 13,
    fontWeight: '700',
  },
  conversationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 12,
    borderRadius: 12,
    paddingHorizontal: 8,
  },
  conversationRowUnread: {
    backgroundColor: 'rgba(25, 130, 255, 0.12)',
  },
  conversationAvatarWrap: {
    position: 'relative',
  },
  conversationAvatar: {
    width: 54,
    height: 54,
    borderRadius: 27,
    backgroundColor: '#24435f',
    alignItems: 'center',
    justifyContent: 'center',
  },
  conversationInitial: {
    color: '#fff',
    fontWeight: '800',
    fontSize: 22,
  },
  onlineDot: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#3ad57d',
    borderWidth: 2,
    borderColor: '#0b1621',
  },
  conversationBody: {
    flex: 1,
    gap: 3,
  },
  conversationMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  conversationName: {
    flex: 1,
    color: '#f5f7fc',
    fontWeight: '700',
    fontSize: 16,
  },
  conversationTime: {
    color: '#93a0b7',
    fontSize: 12,
  },
  conversationMessage: {
    color: '#9aa7bf',
    fontSize: 14,
  },
  conversationMessageUnread: {
    fontWeight: '700',
  },
  conversationTyping: {
    color: '#7fb4ff',
    fontSize: 13,
    fontWeight: '600',
  },
  rowActions: {
    marginTop: 4,
    flexDirection: 'row',
    gap: 12,
  },
  rowActionText: {
    color: '#7fb4ff',
    fontSize: 12,
    fontWeight: '600',
  },
  rowActionDanger: {
    color: '#ff8e94',
  },
  unreadBubble: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    backgroundColor: '#1982ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 11,
  },
  emptyState: {
    alignItems: 'center',
    paddingTop: 30,
    gap: 6,
  },
  emptyStateTitle: {
    color: '#f5f7fc',
    fontSize: 16,
    fontWeight: '700',
  },
  emptyStateText: {
    color: '#92a0b8',
  },
  settingsCard: {
    marginTop: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 6,
  },
  settingsTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  settingsText: {
    fontSize: 13,
    lineHeight: 19,
  },
  composerDock: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 8,
  },
  replyDock: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 8,
    marginTop: 4,
  },
  replyDockBody: {
    flex: 1,
    gap: 2,
  },
  replyDockTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  replyDockText: {
    fontSize: 12,
  },
  replyDockCancel: {
    fontSize: 16,
    fontWeight: '700',
    paddingHorizontal: 8,
  },
  menuOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'center',
    paddingHorizontal: 22,
  },
  menuCard: {
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 8,
  },
  menuTitle: {
    fontSize: 15,
    fontWeight: '800',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  menuAction: {
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  menuActionText: {
    fontSize: 14,
    fontWeight: '700',
  },
  groupModalBody: {
    paddingHorizontal: 14,
    paddingBottom: 12,
    gap: 10,
  },
  groupHero: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 2,
  },
  groupHeroTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  groupHeroText: {
    fontSize: 12,
    lineHeight: 18,
  },
  groupModalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  groupCountBadge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 4,
    fontSize: 11,
    fontWeight: '700',
  },
  groupSelectedChips: {
    gap: 8,
    paddingRight: 4,
  },
  groupChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
  },
  groupChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  groupChipRemove: {
    fontSize: 12,
    fontWeight: '700',
  },
  groupNameInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  groupModalLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  groupMembersList: {
    maxHeight: 220,
  },
  groupEmptyText: {
    fontSize: 13,
    paddingVertical: 6,
  },
  groupMemberRow: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    marginBottom: 8,
  },
  groupMemberName: {
    fontSize: 14,
    fontWeight: '700',
  },
  groupMemberState: {
    marginTop: 2,
    fontSize: 12,
  },
  groupActionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
  },
  groupActionButton: {
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  groupActionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  composerInput: {
    flex: 1,
    backgroundColor: '#162536',
    borderColor: '#26435d',
    borderWidth: 1,
    borderRadius: 14,
    color: '#f5f7fc',
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  sendButton: {
    minWidth: 68,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 14,
    backgroundColor: '#1982ff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendButtonDisabled: {
    backgroundColor: '#315679',
  },
  sendButtonText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
});
