import type { Lesson } from '../engine/types';
import adClickAggregation from './ad-click-aggregation';
import apiGateway from './api-gateway';
import authSessionJwt from './auth-session-jwt';
import backpressure from './backpressure';
import binaryNumbers from './binary-numbers';
import branchPrediction from './branch-prediction';
import btree from './btree';
import cacheAside from './cache-aside';
import cacheHierarchy from './cache-hierarchy';
import cacheStampede from './cache-stampede';
import capConsistency from './cap-consistency';
import casLockfree from './cas-lockfree';
import cdc from './cdc';
import cdn from './cdn';
import chatRealtime from './chat-realtime';
import cicdDeploy from './cicd-deploy';
import circuitBreaker from './circuit-breaker';
import clocksOrdering from './clocks-ordering';
import congestionControl from './congestion-control';
import connectionPool from './connection-pool';
import consistentHashing from './consistent-hashing';
import containerNetworking from './container-networking';
import cpuPipeline from './cpu-pipeline';
import cqrsEventSourcing from './cqrs-event-sourcing';
import dataExport from './data-export';
import dbDeadlock from './db-deadlock';
import deepPagination from './deep-pagination';
import dhcp from './dhcp';
import distributedLock from './distributed-lock';
import distributedScheduler from './distributed-scheduler';
import dns from './dns';
import dockerCompose from './docker-compose';
import dockerContainer from './docker-container';
import dockerImage from './docker-image';
import encapsulation from './encapsulation';
import eventLoop from './event-loop';
import fileStorage from './file-storage';
import fileSystem from './file-system';
import fileUpload from './file-upload';
import flashSale from './flash-sale';
import forkExecSignals from './fork-exec-signals';
import fullTextSearch from './full-text-search';
import garbageCollection from './garbage-collection';
import gossip from './gossip';
import gracefulShutdown from './graceful-shutdown';
import graphql from './graphql';
import groupBy from './group-by';
import grpc from './grpc';
import heartbeat from './heartbeat';
import httpBasics from './http-basics';
import httpCaching from './http-caching';
import httpVersions from './http-versions';
import idempotencyKey from './idempotency-key';
import ieee754 from './ieee754';
import imagePipeline from './image-pipeline';
import indexing from './indexing';
import instructionCycle from './instruction-cycle';
import ioModels from './io-models';
import ipv6 from './ipv6';
import isolationLevels from './isolation-levels';
import joinAlgorithms from './join-algorithms';
import k8sArchitecture from './k8s-architecture';
import k8sConfigHelm from './k8s-config-helm';
import k8sDeployment from './k8s-deployment';
import k8sIngressHpa from './k8s-ingress-hpa';
import kafka from './kafka';
import lanMacIp from './lan-mac-ip';
import leaderboard from './leaderboard';
import likeCounter from './like-counter';
import liveComments from './live-comments';
import loadBalancing from './load-balancing';
import loadLeveling from './load-leveling';
import loggingTracing from './logging-tracing';
import logicGates from './logic-gates';
import lsmTree from './lsm-tree';
import matchmaking from './matchmaking';
import memoryLeak from './memory-leak';
import messageQueue from './message-queue';
import mlfq from './mlfq';
import mtls from './mtls';
import multiRegionFailover from './multi-region-failover';
import mvcc from './mvcc';
import nPlusOne from './n-plus-one';
import nagleDelayedAck from './nagle-delayed-ack';
import nat from './nat';
import newsFeed from './news-feed';
import nginx from './nginx';
import nosqlModeling from './nosql-modeling';
import notificationSystem from './notification-system';
import oauth2Oidc from './oauth2-oidc';
import orderCheckout from './order-checkout';
import otpLogin from './otp-login';
import pageReplacement from './page-replacement';
import passwordHashing from './password-hashing';
import paymentSystem from './payment-system';
import processScheduling from './process-scheduling';
import producerConsumer from './producer-consumer';
import profiling from './profiling';
import prometheusGrafana from './prometheus-grafana';
import proximityService from './proximity-service';
import queryPlanner from './query-planner';
import rabbitmq from './rabbitmq';
import raft from './raft';
import rateLimiterDesign from './rate-limiter-design';
import rateLimiting from './rate-limiting';
import redisCache from './redis-cache';
import replication from './replication';
import requestJourney from './request-journey';
import restApiDesign from './rest-api-design';
import retryBackoff from './retry-backoff';
import rideDispatch from './ride-dispatch';
import routing from './routing';
import saga from './saga';
import scheduledJobs from './scheduled-jobs';
import searchAutocomplete from './search-autocomplete';
import serviceMesh from './service-mesh';
import sharding from './sharding';
import sloAlerting from './slo-alerting';
import slowApiIncident from './slow-api-incident';
import socketApi from './socket-api';
import socketBuffer from './socket-buffer';
import socketPort from './socket-port';
import sqlJoins from './sql-joins';
import statelessScaling from './stateless-scaling';
import subnet from './subnet';
import switchArp from './switch-arp';
import syscall from './syscall';
import tcpHandshake from './tcp-handshake';
import tcpTeardown from './tcp-teardown';
import tcpUdp from './tcp-udp';
import terraform from './terraform';
import threadPool from './thread-pool';
import threadsSync from './threads-sync';
import ticketBooking from './ticket-booking';
import ticketSurge from './ticket-surge';
import tlsHandshake from './tls-handshake';
import transactionalOutbox from './transactional-outbox';
import twoPhaseCommit from './two-phase-commit';
import twosComplement from './twos-complement';
import urlShortener from './url-shortener';
import virtualMemory from './virtual-memory';
import voucherRedeem from './voucher-redeem';
import walRecovery from './wal-recovery';
import walletTransfer from './wallet-transfer';
import webSecurity from './web-security';
import webhooks from './webhooks';
import websocket from './websocket';
import windowFunctions from './window-functions';
import writeSkew from './write-skew';
import writeStrategies from './write-strategies';
import zeroCopy from './zero-copy';
import zeroDowntimeMigration from './zero-downtime-migration';

/** Danh sách mọi bài học. Thêm bài mới: tạo file src/lessons/<id>.tsx rồi chạy node scripts/new-lesson-stubs.mjs. */
export const LESSONS: Lesson[] = [
  adClickAggregation,
  apiGateway,
  authSessionJwt,
  backpressure,
  binaryNumbers,
  branchPrediction,
  btree,
  cacheAside,
  cacheHierarchy,
  cacheStampede,
  capConsistency,
  casLockfree,
  cdc,
  cdn,
  chatRealtime,
  cicdDeploy,
  circuitBreaker,
  clocksOrdering,
  congestionControl,
  connectionPool,
  consistentHashing,
  containerNetworking,
  cpuPipeline,
  cqrsEventSourcing,
  dataExport,
  dbDeadlock,
  deepPagination,
  dhcp,
  distributedLock,
  distributedScheduler,
  dns,
  dockerCompose,
  dockerContainer,
  dockerImage,
  encapsulation,
  eventLoop,
  fileStorage,
  fileSystem,
  fileUpload,
  flashSale,
  forkExecSignals,
  fullTextSearch,
  garbageCollection,
  gossip,
  gracefulShutdown,
  graphql,
  groupBy,
  grpc,
  heartbeat,
  httpBasics,
  httpCaching,
  httpVersions,
  idempotencyKey,
  ieee754,
  imagePipeline,
  indexing,
  instructionCycle,
  ioModels,
  ipv6,
  isolationLevels,
  joinAlgorithms,
  k8sArchitecture,
  k8sConfigHelm,
  k8sDeployment,
  k8sIngressHpa,
  kafka,
  lanMacIp,
  leaderboard,
  likeCounter,
  liveComments,
  loadBalancing,
  loadLeveling,
  loggingTracing,
  logicGates,
  lsmTree,
  matchmaking,
  memoryLeak,
  messageQueue,
  mlfq,
  mtls,
  multiRegionFailover,
  mvcc,
  nPlusOne,
  nagleDelayedAck,
  nat,
  newsFeed,
  nginx,
  nosqlModeling,
  notificationSystem,
  oauth2Oidc,
  orderCheckout,
  otpLogin,
  pageReplacement,
  passwordHashing,
  paymentSystem,
  processScheduling,
  producerConsumer,
  profiling,
  prometheusGrafana,
  proximityService,
  queryPlanner,
  rabbitmq,
  raft,
  rateLimiterDesign,
  rateLimiting,
  redisCache,
  replication,
  requestJourney,
  restApiDesign,
  retryBackoff,
  rideDispatch,
  routing,
  saga,
  scheduledJobs,
  searchAutocomplete,
  serviceMesh,
  sharding,
  sloAlerting,
  slowApiIncident,
  socketApi,
  socketBuffer,
  socketPort,
  sqlJoins,
  statelessScaling,
  subnet,
  switchArp,
  syscall,
  tcpHandshake,
  tcpTeardown,
  tcpUdp,
  terraform,
  threadPool,
  threadsSync,
  ticketBooking,
  ticketSurge,
  tlsHandshake,
  transactionalOutbox,
  twoPhaseCommit,
  twosComplement,
  urlShortener,
  virtualMemory,
  voucherRedeem,
  walRecovery,
  walletTransfer,
  webSecurity,
  webhooks,
  websocket,
  windowFunctions,
  writeSkew,
  writeStrategies,
  zeroCopy,
  zeroDowntimeMigration,
].sort((a, b) => a.order - b.order);

export const lessonById = (id: string) => LESSONS.find((l) => l.id === id);
