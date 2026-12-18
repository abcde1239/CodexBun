# WorkManager starts before React. Room instantiates its generated database by reflection.
-keep class androidx.work.impl.WorkDatabase_Impl { <init>(); }
