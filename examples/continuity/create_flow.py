"""Run in its own Python process with Django installed."""
from hashlib import sha256
import json
from pathlib import Path
from secrets import token_hex
import sys

import django
from django.conf import settings

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "skills/proofclimb/scripts"))
from django_flow import discover, exercise

backend = "django.core.mail.backends.locmem.EmailBackend"
mail = ({"MAILERS": {"default": {"BACKEND": backend}}} if django.VERSION >= (6, 1)
        else {"EMAIL_BACKEND": backend})
settings.configure(
    DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": ":memory:"}},
    INSTALLED_APPS=["django.contrib.contenttypes"], ROOT_URLCONF=__name__,
    SECRET_KEY=token_hex(32), ALLOWED_HOSTS=["testserver"],
    TEMPLATES=[{"BACKEND": "django.template.backends.django.DjangoTemplates",
                "APP_DIRS": True}], **mail)
django.setup()

from django import forms
from django.db import connection, models
from django.http import HttpResponse
from django.template import RequestContext, Template
from django.test import Client
from django.test.utils import setup_test_environment
from django.urls import path


class Request(models.Model):
    description = models.CharField(max_length=48)

    class Meta:
        app_label = "workshop"


class Entry(forms.Form):
    subject = forms.CharField(max_length=48)

    def submit(self):
        item = Request(description=self.cleaned_data["subject"])
        item.save()


def enter(request):
    form = Entry(request.POST if request.method == "POST" else None)
    if form.is_valid():
        form.submit()
        return HttpResponse("Saved", status=201)
    template = Template('<form method="post">{{ form }}<button>Send</button></form>')
    return HttpResponse(template.render(RequestContext(request, {"form": form})))


urlpatterns = [path("new/", enter, name="enter")]
setup_test_environment()
with connection.schema_editor() as editor:
    editor.create_model(Request)


def fresh():
    return {"client": Client(), "url": "/new/", "model": Request,
            "defaults": {"subject": "Check stock"}}


def revision():
    return sha256(Path(__file__).read_bytes() + django.get_version().encode()).hexdigest()


if __name__ == "__main__":
    plan = discover(fresh, revision())
    report = exercise(fresh, plan, plan["pin"])
    assert report["complete"] and Request.objects.count() == 0
    assert report["links"][0]["column"] == "description"
    print(json.dumps({"plan": plan, "report": report}, indent=2))
