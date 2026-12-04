from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = '{{S:django:main}}'
DEBUG = True
ALLOWED_HOSTS = ['localhost', '127.0.0.1']

DATABASES = {
    'default': {
        'ENGINE': 'django.db.backends.postgresql',
        'NAME': 'clinic',
        'USER': 'clinic',
        'PASSWORD': '{{S:password:pg}}',
        'HOST': 'db',
        'PORT': '5432',
    }
}

STRIPE_RESTRICTED_KEY = "{{S:stripe_restricted:billing}}"
TIME_ZONE = 'Asia/Kolkata'
