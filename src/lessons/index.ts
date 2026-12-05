import type { Lesson } from '../engine/types';
import { APPLIED_LESSONS } from './applied';
import adClickAggregation from './ad-click-aggregation';
import apiGateway from './api-gateway';
import apiVersioning from './api-versioning';
import asyncAwait from './async-await';
import authSessionJwt from './auth-session-jwt';
import authorizationRbac from './authorization-rbac';
import backpressure from './backpressure';
import backupPitr from './backup-pitr';
import batchMapreduce from './batch-mapreduce';
import bigO from './big-o';
import binaryNumbers from './binary-numbers';
import binarySearch from './binary-search';
import bloomHll from './bloom-hll';
import branchPrediction from './branch-prediction';
import btree from './btree';
import bulkImport from './bulk-import';
import cacheAside from './cache-aside';
import cacheHierarchy from './cache-hierarchy';
import cacheStampede from './cache-stampede';
import callStack from './call-stack';
import cancellationDeadline from './cancellation-deadline';
import capConsistency from './cap-consistency';
import capacityEstimation from './capacity-estimation';
import casLockfree from './cas-lockfree';
import cdc from './cdc';
import cdn from './cdn';
import chatRealtime from './chat-realtime';
import cicdDeploy from './cicd-deploy';
import circuitBreaker from './circuit-breaker';
import clocksOrdering from './clocks-ordering';
import cloudVpc from './cloud-vpc';
import cohortRetention from './cohort-retention';
import collabEditing from './collab-editing';
import compileInterpret from './compile-interpret';
import configSecrets from './config-secrets';
import congestionControl from './congestion-control';
import connectionPool from './connection-pool';
import consistentHashing from './consistent-hashing';
import containerNetworking from './container-networking';
import containerSecurity from './container-security';
import contractTesting from './contract-testing';
import corsCookies from './cors-cookies';
import cpuPipeline from './cpu-pipeline';
import cqrsEventSourcing from './cqrs-event-sourcing';
import cryptoBasics from './crypto-basics';
import dataExport from './data-export';
import dbDeadlock from './db-deadlock';
import deepPagination from './deep-pagination';
import dhcp from './dhcp';
import diskFullIncident from './disk-full-incident';
import distributedLock from './distributed-lock';
import distributedScheduler from './distributed-scheduler';
import dns from './dns';
import dnsInProduction from './dns-in-production';
import dockerCompose from './docker-compose';
import dockerContainer from './docker-container';
import dockerImage from './docker-image';
import encapsulation from './encapsulation';
import endianness from './endianness';
import errorHandling from './error-handling';
import etlIncremental from './etl-incremental';
import eventLoop from './event-loop';
import falseSharing from './false-sharing';
import featureFlags from './feature-flags';
import fileStorage from './file-storage';
import fileSystem from './file-system';
import fileUpload from './file-upload';
import flashSale from './flash-sale';
import forkExecSignals from './fork-exec-signals';
import fullTextSearch from './full-text-search';
import garbageCollection from './garbage-collection';
import gitBasics from './git-basics';
import gitopsArgocd from './gitops-argocd';
import gossip from './gossip';
import gracefulShutdown from './graceful-shutdown';
import graphql from './graphql';
import greenThreads from './green-threads';
import groupBy from './group-by';
import grpc from './grpc';
import hashTable from './hash-table';
import heapTopk from './heap-topk';
import heartbeat from './heartbeat';
import httpBasics from './http-basics';
import httpCaching from './http-caching';
import httpVersions from './http-versions';
import idGeneration from './id-generation';
import idempotencyKey from './idempotency-key';
import ieee754 from './ieee754';
import imagePipeline from './image-pipeline';
import incidentPostmortem from './incident-postmortem';
import indexing from './indexing';
import instructionCycle from './instruction-cycle';
import integrationTesting from './integration-testing';
import ioModels from './io-models';
import ipv6 from './ipv6';
import isolationLevels from './isolation-levels';
import jobQueueDb from './job-queue-db';
import joinAlgorithms from './join-algorithms';
import k8sArchitecture from './k8s-architecture';
import k8sConfigHelm from './k8s-config-helm';
import k8sDeployment from './k8s-deployment';
import k8sIngressHpa from './k8s-ingress-hpa';
import k8sTroubleshooting from './k8s-troubleshooting';
import kafka from './kafka';
import lanMacIp from './lan-mac-ip';
import layeredArchitecture from './layered-architecture';
import leaderboard from './leaderboard';
import likeCounter from './like-counter';
import linuxPerfTriage from './linux-perf-triage';
import linuxShell from './linux-shell';
import liveComments from './live-comments';
import liveDataMigration from './live-data-migration';
import loadBalancing from './load-balancing';
import loadLeveling from './load-leveling';
import loadTesting from './load-testing';
import logPipeline from './log-pipeline';
import loggingTracing from './logging-tracing';
import logicGates from './logic-gates';
import lruCache from './lru-cache';
import lsmTree from './lsm-tree';
import matchmaking from './matchmaking';
import memoryLeak from './memory-leak';
import memoryModel from './memory-model';
import merkleTree from './merkle-tree';
import messageQueue from './message-queue';
import metricsTsdb from './metrics-tsdb';
import mlfq from './mlfq';
import monolithMicroservices from './monolith-microservices';
import mtls from './mtls';
import mtuFragmentation from './mtu-fragmentation';
import multiRegionFailover from './multi-region-failover';
import multiTenantSaas from './multi-tenant-saas';
import mvcc from './mvcc';
import nPlusOne from './n-plus-one';
import nagleDelayedAck from './nagle-delayed-ack';
import nat from './nat';
import networkTroubleshooting from './network-troubleshooting';
import newsFeed from './news-feed';
import nginx from './nginx';
import nosqlModeling from './nosql-modeling';
import notificationSystem from './notification-system';
import oauth2Oidc from './oauth2-oidc';
import olapColumnar from './olap-columnar';
import oomIncident from './oom-incident';
import optimisticLocking from './optimistic-locking';
import orderCheckout from './order-checkout';
import otpLogin from './otp-login';
import pageReplacement from './page-replacement';
import parquetDataLake from './parquet-data-lake';
import passwordHashing from './password-hashing';
import passwordReset from './password-reset';
import paymentReconciliation from './payment-reconciliation';
import paymentSystem from './payment-system';
import processScheduling from './process-scheduling';
import producerConsumer from './producer-consumer';
import profiling from './profiling';
import prometheusGrafana from './prometheus-grafana';
import proximityService from './proximity-service';
import proxyHeaders from './proxy-headers';
import queryPlanner from './query-planner';
import quorumReplication from './quorum-replication';
import rabbitmq from './rabbitmq';
import raft from './raft';
import rateLimiterDesign from './rate-limiter-design';
import rateLimiting from './rate-limiting';
import redisCache from './redis-cache';
import redisClusterFailover from './redis-cluster-failover';
import redisClusterHotkey from './redis-cluster-hotkey';
import redisClusterResharding from './redis-cluster-resharding';
import redisClusterSlots from './redis-cluster-slots';
import redisDataStructures from './redis-data-structures';
import refactoringLegacy from './refactoring-legacy';
import regexRedos from './regex-redos';
import replication from './replication';
import requestJourney from './request-journey';
import restApiDesign from './rest-api-design';
import retryBackoff from './retry-backoff';
import retryStorm from './retry-storm';
import rideDispatch from './ride-dispatch';
import routing from './routing';
import saga from './saga';
import scheduledJobs from './scheduled-jobs';
import schemaDesign from './schema-design';
import searchAutocomplete from './search-autocomplete';
import searchSync from './search-sync';
import serialization from './serialization';
import serviceMesh from './service-mesh';
import sharding from './sharding';
import skipList from './skip-list';
import sloAlerting from './slo-alerting';
import slowApiIncident from './slow-api-incident';
import socketApi from './socket-api';
import socketBuffer from './socket-buffer';
import socketPort from './socket-port';
import sqlJoins from './sql-joins';
import sseLongPolling from './sse-long-polling';
import statelessScaling from './stateless-scaling';
import streamProcessing from './stream-processing';
import structAlignment from './struct-alignment';
import subnet from './subnet';
import switchArp from './switch-arp';
import syscall from './syscall';
import systemdService from './systemd-service';
import tablePartitioning from './table-partitioning';
import tailLatency from './tail-latency';
import tcpHandshake from './tcp-handshake';
import tcpKeepaliveTimeouts from './tcp-keepalive-timeouts';
import tcpTeardown from './tcp-teardown';
import tcpUdp from './tcp-udp';
import terraform from './terraform';
import textEncoding from './text-encoding';
import threadPool from './thread-pool';
import threadsSync from './threads-sync';
import ticketBooking from './ticket-booking';
import ticketSurge from './ticket-surge';
import timestampsTimezone from './timestamps-timezone';
import tlsHandshake from './tls-handshake';
import topoSort from './topo-sort';
import transactionalOutbox from './transactional-outbox';
import transactionsAcid from './transactions-acid';
import twoPhaseCommit from './two-phase-commit';
import twosComplement from './twos-complement';
import unitTesting from './unit-testing';
import urlShortener from './url-shortener';
import videoStreaming from './video-streaming';
import virtualMemory from './virtual-memory';
import voucherRedeem from './voucher-redeem';
import walRecovery from './wal-recovery';
import walletTransfer from './wallet-transfer';
import webCrawler from './web-crawler';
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
  ...APPLIED_LESSONS,
  adClickAggregation,
  apiGateway,
  apiVersioning,
  asyncAwait,
  authSessionJwt,
  authorizationRbac,
  backpressure,
  backupPitr,
  batchMapreduce,
  bigO,
  binaryNumbers,
  binarySearch,
  bloomHll,
  branchPrediction,
  btree,
  bulkImport,
  cacheAside,
  cacheHierarchy,
  cacheStampede,
  callStack,
  cancellationDeadline,
  capConsistency,
  capacityEstimation,
  casLockfree,
  cdc,
  cdn,
  chatRealtime,
  cicdDeploy,
  circuitBreaker,
  clocksOrdering,
  cloudVpc,
  cohortRetention,
  collabEditing,
  compileInterpret,
  configSecrets,
  congestionControl,
  connectionPool,
  consistentHashing,
  containerNetworking,
  containerSecurity,
  contractTesting,
  corsCookies,
  cpuPipeline,
  cqrsEventSourcing,
  cryptoBasics,
  dataExport,
  dbDeadlock,
  deepPagination,
  dhcp,
  diskFullIncident,
  distributedLock,
  distributedScheduler,
  dns,
  dnsInProduction,
  dockerCompose,
  dockerContainer,
  dockerImage,
  encapsulation,
  endianness,
  errorHandling,
  etlIncremental,
  eventLoop,
  falseSharing,
  featureFlags,
  fileStorage,
  fileSystem,
  fileUpload,
  flashSale,
  forkExecSignals,
  fullTextSearch,
  garbageCollection,
  gitBasics,
  gitopsArgocd,
  gossip,
  gracefulShutdown,
  graphql,
  greenThreads,
  groupBy,
  grpc,
  hashTable,
  heapTopk,
  heartbeat,
  httpBasics,
  httpCaching,
  httpVersions,
  idGeneration,
  idempotencyKey,
  ieee754,
  imagePipeline,
  incidentPostmortem,
  indexing,
  instructionCycle,
  integrationTesting,
  ioModels,
  ipv6,
  isolationLevels,
  jobQueueDb,
  joinAlgorithms,
  k8sArchitecture,
  k8sConfigHelm,
  k8sDeployment,
  k8sIngressHpa,
  k8sTroubleshooting,
  kafka,
  lanMacIp,
  layeredArchitecture,
  leaderboard,
  likeCounter,
  linuxPerfTriage,
  linuxShell,
  liveComments,
  liveDataMigration,
  loadBalancing,
  loadLeveling,
  loadTesting,
  logPipeline,
  loggingTracing,
  logicGates,
  lruCache,
  lsmTree,
  matchmaking,
  memoryLeak,
  memoryModel,
  merkleTree,
  messageQueue,
  metricsTsdb,
  mlfq,
  monolithMicroservices,
  mtls,
  mtuFragmentation,
  multiRegionFailover,
  multiTenantSaas,
  mvcc,
  nPlusOne,
  nagleDelayedAck,
  nat,
  networkTroubleshooting,
  newsFeed,
  nginx,
  nosqlModeling,
  notificationSystem,
  oauth2Oidc,
  olapColumnar,
  oomIncident,
  optimisticLocking,
  orderCheckout,
  otpLogin,
  pageReplacement,
  parquetDataLake,
  passwordHashing,
  passwordReset,
  paymentReconciliation,
  paymentSystem,
  processScheduling,
  producerConsumer,
  profiling,
  prometheusGrafana,
  proximityService,
  proxyHeaders,
  queryPlanner,
  quorumReplication,
  rabbitmq,
  raft,
  rateLimiterDesign,
  rateLimiting,
  redisCache,
  redisClusterFailover,
  redisClusterHotkey,
  redisClusterResharding,
  redisClusterSlots,
  redisDataStructures,
  refactoringLegacy,
  regexRedos,
  replication,
  requestJourney,
  restApiDesign,
  retryBackoff,
  retryStorm,
  rideDispatch,
  routing,
  saga,
  scheduledJobs,
  schemaDesign,
  searchAutocomplete,
  searchSync,
  serialization,
  serviceMesh,
  sharding,
  skipList,
  sloAlerting,
  slowApiIncident,
  socketApi,
  socketBuffer,
  socketPort,
  sqlJoins,
  sseLongPolling,
  statelessScaling,
  streamProcessing,
  structAlignment,
  subnet,
  switchArp,
  syscall,
  systemdService,
  tablePartitioning,
  tailLatency,
  tcpHandshake,
  tcpKeepaliveTimeouts,
  tcpTeardown,
  tcpUdp,
  terraform,
  textEncoding,
  threadPool,
  threadsSync,
  ticketBooking,
  ticketSurge,
  timestampsTimezone,
  tlsHandshake,
  topoSort,
  transactionalOutbox,
  transactionsAcid,
  twoPhaseCommit,
  twosComplement,
  unitTesting,
  urlShortener,
  videoStreaming,
  virtualMemory,
  voucherRedeem,
  walRecovery,
  walletTransfer,
  webCrawler,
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
