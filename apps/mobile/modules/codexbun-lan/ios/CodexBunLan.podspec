Pod::Spec.new do |s|
  s.name = 'CodexBunLan'
  s.version = '1.0.0'
  s.summary = 'CodexBun pinned LAN transport'
  s.homepage = 'https://github.com/abcde1239/CodexBun'
  s.license = 'MIT'
  s.author = 'CodexBun'
  s.source = { :git => 'https://github.com/abcde1239/CodexBun' }
  s.platform = :ios, '16.4'
  s.swift_version = '6.0'
  s.static_framework = true
  s.frameworks = 'CryptoKit', 'Security'
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
